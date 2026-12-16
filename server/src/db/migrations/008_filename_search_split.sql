-- The english text-search dictionary doesn't split on '.', '_', or '-',
-- so 'regression.txt' was being indexed as a single opaque token.
-- Substitute those separators with spaces before tokenizing so a search
-- for 'regression' (stems to 'regress') matches 'regression.txt'.
CREATE OR REPLACE FUNCTION files_search_update() RETURNS TRIGGER AS $$
BEGIN
    NEW.search_vector := to_tsvector('english',
        regexp_replace(COALESCE(NEW.filename, ''), '[._\-]+', ' ', 'g')
    );
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- Reindex existing rows by triggering the BEFORE UPDATE.
UPDATE files SET filename = filename;
