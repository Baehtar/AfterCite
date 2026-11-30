# Aftercite

Aftercite watches research topics for new papers, adds relevant results to a reading agenda, and follows corrections and retractions into the exact notes that cite them. The interactive graph connects watched topics, papers, publisher updates, citations, and Obsidian-style note links.

## Run the example

Install Node.js 24 or later. From the repository root run:

```sh
npm start
```

Open [http://127.0.0.1:4321](http://127.0.0.1:4321). The first launch imports the example vault and runs against a dated metadata snapshot. It needs no install step, network connection, API key, or model download. The scan still parses your current notes, finds relevant papers, and writes to SQLite.

The example contains two notes that cite the same paper. One relies on its findings. The other discusses its retraction. Open **Review queue** to see the task, **Reading agenda** to see its disposition, and **Run history** to download the trace. Edit either note and use **Scan now** to rerun the analysis. Click graph nodes and their connections, search by title or DOI, and drag or zoom to explore.

## Watch your own topics

```sh
node src/server.mjs --live
```

Stop the example server first if it is using the same port. Select **Track a topic** and enter a focused search such as `lutetium hydride superconductivity`. Aftercite searches Crossref immediately when the worker is available, then every 30 minutes while the app is running. It keeps a rolling publication window so nearby scans overlap and deduplicates by DOI. New matches go to the reading agenda. App data persists in `data/live.sqlite` in live mode and `data/demo.sqlite` in the example.

| Setting | Default | Purpose |
| --- | --- | --- |
| `VAULT_DIR` | `workspace` | Path to a vault with a trusted `library.bib` and a `notes/` directory |
| `AFTERCITE_INTERVAL_MINUTES` | `30` | Set the watch interval. Set it to 0 for manual scans |
| `PORT` | `4321` | Local interface port |
| `CROSSREF_EMAIL` | unset | Optional contact address for Crossref's polite API pool |
| `AFTERCITE_OLLAMA_MODEL` | unset | Optional installed Ollama model for citation interpretation at `127.0.0.1:11434`. The default uses local rules |

Notes support bracketed citation keys such as `[@paperKey]`, DOI citations present in the trusted bibliography, and Obsidian-style `[[Note titles]]`. Markdown, plain text, JSON and offline HTML can be read from the notes directory. The original files are read-only. A **review task** records an inferred citation role and a link to the publisher evidence. It leaves the scientific judgment to the researcher.

## Open the graph in Obsidian

```sh
node src/export.mjs obsidian-export
node src/export.mjs --live live-obsidian-export
```

Open the generated folder as a vault in Obsidian. The export creates linked Markdown pages for topics, papers, indexed notes and publisher updates. Use a fresh output folder to get a new full snapshot. The exporter preserves existing files.

## Verify the behavior

```sh
npm test
node scripts/trap-pack.mjs PATH_TO_EXTRACTED_PACK
```

The test suite covers the normal pipeline, idempotence, stop behavior, concurrent edits, bounded source retries, graph edges, and the local HTTP entry point. The HTTP test needs loopback access. The official evaluation uses only the `traps/` folder during execution. See [Trap Pack results](tests/trap-pack/RESULTS.md) and [Agent design](AGENT.md).

## Coverage

Crossref metadata and a bounded recent-results window determine what the watcher can discover. A paper without a DOI or deposited publication update may require manual review. The watcher processes up to 80 candidates and files up to 16 matches per topic per scan. Publication-status checks prioritize active citations and newly discovered work and rotate through the remainder. Citation interpretation uses conservative local rules by default. The optional Ollama path has the same write policy. The graph displays a bounded subset of the library, and all indexed papers are available in the library view. Offline mode replays historical records and deliberately ignores today's publication window.

The [example paper](https://www.nature.com/articles/s41586-023-05742-0) and its [retraction notice](https://www.nature.com/articles/s41586-023-06774-2) come from Nature. Update metadata is attributed to [Crossref and Retraction Watch](https://www.crossref.org/documentation/retrieve-metadata/retraction-watch/). The workspace notes are fictional.

## WhatsApp citation alerts

Aftercite can send one WhatsApp alert per publisher notice when a live scan creates an affected-citation review. Retractions, corrections and other notices that produce a review use the same queue. Existing reviews are retained when you enable alerts.

1. In your WhatsApp Business account, create an approved template named aftercite_citation_alert with three positional body parameters. Suggested body: “Aftercite found a {{1}} that affects a citation in your workspace. Paper: {{2}}. Publisher notice: {{3}}. Open Aftercite to review the affected citation.”
2. Copy .env.example to .env and set WHATSAPP_ENABLED=true, WHATSAPP_TOKEN, WHATSAPP_PHONE_NUMBER_ID, WHATSAPP_API_VERSION (from your Meta app), and WHATSAPP_TO (an opted-in recipient in international format, including +). Match the optional template name and language to your approved template. Keep .env local.
3. Start with node --env-file=.env src/server.mjs --live. Run history records whether Meta accepted the request, rejected it, or gave an unconfirmed result. An unconfirmed send is recorded for review, without an automatic resend. Only public paper metadata and the publisher DOI link are sent. Local notes stay in Aftercite.

[WhatsApp Cloud API documentation](https://developers.facebook.com/documentation/business-messaging/whatsapp/overview/)

## Telegram citation alerts

Telegram sends the same citation alerts as WhatsApp. Choose either channel or enable both. A new citation review queues one notification per notice per enabled channel. Alerts include public publication details. Note excerpts stay in the workspace.

1. Create a bot with @BotFather. Open a private chat with your bot and press Start, or add the bot to a group whose members opted in and send a command addressed to it.
2. Use the bot’s getUpdates method locally to find the numeric message.chat.id for that chat. Keep your token private. Set TELEGRAM_ENABLED=true, TELEGRAM_BOT_TOKEN, and TELEGRAM_CHAT_ID in your local .env. You can leave the WhatsApp settings disabled.
3. Start with node --env-file=.env src/server.mjs --live. Telegram acceptance and failures appear in Run history. Delivery starts with newly created citation reviews.

[Telegram bot setup](https://core.telegram.org/bots/faq#how-do-i-create-a-bot) · [Telegram getUpdates reference](https://core.telegram.org/bots/api#getupdates)

## Watch an individual paper

Open **Find a paper**, search by title or DOI, and choose **Watch paper** next to the matching result. Aftercite saves that exact DOI in your library, checks it for publisher updates, and shows the last successful check in **Watched papers**. The existing citation-review workflow connects any matching notes to those notices.
