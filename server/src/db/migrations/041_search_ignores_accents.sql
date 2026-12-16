-- 041: search ignores accents (fix E9, decision D-134).
--
-- Every search vector and query used the plain 'english' setup, which keeps accents,
-- so 'cafe' missed 'café'. This adds 'forge_english': the english setup with the
-- unaccent dictionary in front of the stemmer, moves the five search triggers to it,
-- and rebuilds the stored vectors once. SearchService queries use the same setup.
--
-- unaccent ships with Ubuntu's postgresql-16 package and is a trusted extension
-- (PostgreSQL 13+), so the database owner can add it without a superuser. On
-- homebox forge_live is owned by the forge_live role (clean-import.sh createdb -O).
-- If the role may not add it, this file stops before changing anything (it runs as
-- one transaction); a superuser then runs, once:
--   sudo -u postgres psql -d forge_live -c 'CREATE EXTENSION IF NOT EXISTS unaccent'
-- and Forge is started again.

CREATE EXTENSION IF NOT EXISTS unaccent;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_ts_config WHERE cfgname = 'forge_english') THEN
        CREATE TEXT SEARCH CONFIGURATION forge_english (COPY = english);
    END IF;
END $$;

-- Only the token types that can hold non-ASCII letters; asciiword stays as it was.
ALTER TEXT SEARCH CONFIGURATION forge_english
    ALTER MAPPING FOR word, hword, hword_part WITH unaccent, english_stem;

CREATE OR REPLACE FUNCTION users_search_update() RETURNS TRIGGER AS $$
BEGIN
    NEW.search_vector := to_tsvector('forge_english',
        COALESCE(NEW.username, '') || ' ' ||
        COALESCE(NEW.display_name, '') || ' ' ||
        COALESCE(NEW.bio, ''));
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- Same separator split as migration 008.
CREATE OR REPLACE FUNCTION files_search_update() RETURNS TRIGGER AS $$
BEGIN
    NEW.search_vector := to_tsvector('forge_english',
        regexp_replace(COALESCE(NEW.filename, ''), '[._\-]+', ' ', 'g')
    );
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION messages_search_update() RETURNS TRIGGER AS $$
BEGIN
    NEW.search_vector := to_tsvector('forge_english', COALESCE(NEW.content, ''));
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION projects_search_update() RETURNS TRIGGER AS $$
BEGIN
    NEW.search_vector := to_tsvector('forge_english',
        COALESCE(NEW.title, '') || ' ' ||
        COALESCE(NEW.description_md, ''));
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION notes_search_update() RETURNS TRIGGER AS $$
BEGIN
    NEW.search_vector := to_tsvector('forge_english',
        COALESCE(NEW.title, '') || ' ' ||
        COALESCE(NEW.body_md, ''));
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- Rebuild the stored vectors once (the search triggers are the only triggers on these
-- tables, so nothing else changes).
UPDATE users SET search_vector = to_tsvector('forge_english',
        COALESCE(username, '') || ' ' || COALESCE(display_name, '') || ' ' || COALESCE(bio, ''));
UPDATE files SET search_vector = to_tsvector('forge_english',
        regexp_replace(COALESCE(filename, ''), '[._\-]+', ' ', 'g'));
UPDATE messages SET search_vector = to_tsvector('forge_english', COALESCE(content, ''));
UPDATE projects SET search_vector = to_tsvector('forge_english',
        COALESCE(title, '') || ' ' || COALESCE(description_md, ''));
UPDATE notes SET search_vector = to_tsvector('forge_english',
        COALESCE(title, '') || ' ' || COALESCE(body_md, ''));
