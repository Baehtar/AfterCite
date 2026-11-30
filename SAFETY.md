# Aftercite controls

- The local vault is read-only. Configured BibTeX entries authorize citation lookup. Untrusted documents can identify passages using those entries. They cannot expand the network allowlist or choose write destinations.
- The live adapter sends user-configured search terms and validated DOI lookups to Crossref. It rejects redirects. Only local text classification may receive note excerpts if a local Ollama model is enabled.
- HTML is ingested as text. The browser renders source text using text nodes. The app binds to loopback, checks the HTTP host and blocks cross-origin changes. The model receives no tools.
- The run stages changes in memory, re-reads the vault to check for stale input, and commits permitted actions to SQLite together. The trace queries the committed records. Repeated scans use the same DOI, notice and passage identifiers.
- **Stop run** aborts the current fetch and prevents staged changes from committing. The agent stays asleep across reloads and restarts. **Wake agent** starts a fresh scan and resumes the schedule. An already completed transaction remains recorded. Download the JSONL trace in Run history. Traces contain exact citation passages and file names, so use the fictional vault for logs intended for public sharing.
