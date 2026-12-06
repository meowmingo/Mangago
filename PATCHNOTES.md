# Mangago patch notes

Versions are the manifest version that Seanime shows.

## 1.0.0 (6 Dec 2026)
- First version for mangago.me.
- Search uses Mangago's own search and lists each manga's alternative titles
  and cover, which Seanime uses to pick the right match.
- Chapters come from the manga's chapter table, oldest first, numbered from
  their labels ("Ch.12.5", "Vol.2 Ch.10 : Title"). Re-uploads of a chapter
  ("[Better Quality]", "fixed quality") show once, as the newest upload.
  Notices and specials only appear for a manga without numbered chapters.
- Pages: Mangago encrypts each chapter's page list; the key is read from the
  site's own script every time it changes, so a new key needs no update.
- Some pages on Mangago are stored scrambled: cut into shuffled tiles that
  only its own website puts back together. Seanime extensions can only pass
  on image links, so those pages are left out and named in the log. This
  mostly affects big licensed series (e.g. One Punch Man); manhwa, webtoons
  and user uploads were not affected in testing.
