-- Deleting a file that a chat message references must detach the attachment,
-- not FK-error the delete (flagged as out-of-scope risk in chunk 76).
-- messageToJson already emits attachment: null when the LEFT JOIN misses.
ALTER TABLE messages DROP CONSTRAINT messages_attachment_file_id_fkey;
ALTER TABLE messages ADD CONSTRAINT messages_attachment_file_id_fkey
    FOREIGN KEY (attachment_file_id) REFERENCES files(id) ON DELETE SET NULL;
