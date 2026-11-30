import { DatabaseSync } from 'node:sqlite';

const parse = value => JSON.parse(value);
const serialize = value => JSON.stringify(value);

const channelLabels = { whatsapp: 'WhatsApp', telegram: 'Telegram' };

export function openStore(location, { alertChannels = [] } = {}) {
  const db = new DatabaseSync(location);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 3000;
    CREATE TABLE IF NOT EXISTS topics (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, query TEXT NOT NULL, days INTEGER NOT NULL, scanned TEXT
    );
    CREATE TABLE IF NOT EXISTS papers (
      doi TEXT PRIMARY KEY, body TEXT NOT NULL, added TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS watched_papers (
      doi TEXT PRIMARY KEY REFERENCES papers(doi), added TEXT NOT NULL, checked TEXT
    );
    CREATE TABLE IF NOT EXISTS topic_papers (
      topic TEXT REFERENCES topics(id), doi TEXT REFERENCES papers(doi),
      reason TEXT NOT NULL, PRIMARY KEY (topic, doi)
    );
    CREATE TABLE IF NOT EXISTS notes (path TEXT PRIMARY KEY, body TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS notices (id TEXT PRIMARY KEY, doi TEXT NOT NULL, body TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS reviews (id TEXT PRIMARY KEY, body TEXT NOT NULL, resolved TEXT);
    CREATE TABLE IF NOT EXISTS agenda (
      doi TEXT PRIMARY KEY REFERENCES papers(doi), status TEXT NOT NULL, added TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS runs (
      id TEXT PRIMARY KEY, mode TEXT NOT NULL, trigger TEXT NOT NULL,
      status TEXT NOT NULL, started TEXT NOT NULL, finished TEXT, report TEXT
    );
    CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY AUTOINCREMENT, run TEXT NOT NULL REFERENCES runs(id),
      at TEXT NOT NULL, step TEXT NOT NULL, detail TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS event_run ON events(run, id);
    CREATE TABLE IF NOT EXISTS alert_outbox (
      channel TEXT NOT NULL, notice TEXT NOT NULL, run TEXT NOT NULL REFERENCES runs(id),
      body TEXT NOT NULL, status TEXT NOT NULL, updated TEXT NOT NULL, PRIMARY KEY (channel, notice)
    );
  `);
  const query = (sql, ...args) => db.prepare(sql).all(...args);
  const one = (sql, ...args) => db.prepare(sql).get(...args);
  const exec = (sql, ...args) => db.prepare(sql).run(...args);
  if (one("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='whatsapp_outbox'")) {
    exec("INSERT OR IGNORE INTO alert_outbox SELECT 'whatsapp', notice, run, body, status, updated FROM whatsapp_outbox");
  }
  const now = () => new Date().toISOString();
  const topicList = () => query('SELECT * FROM topics ORDER BY name');
  const watchedPapers = () => query('SELECT doi, added, checked FROM watched_papers ORDER BY checked, added, doi');
  const noticeList = () => query('SELECT body FROM notices').map(row => parse(row.body));
  const paperList = () => query('SELECT body, added FROM papers ORDER BY added DESC, doi').map(row => ({ ...parse(row.body), added: row.added }));
  function audit(run, step, detail) {
    exec('INSERT INTO events (run, at, step, detail) VALUES (?, ?, ?, ?)', run, now(), step, serialize(detail));
  }
  function putPaper(body, at) {
    const previous = one('SELECT body FROM papers WHERE doi=?', body.doi);
    const old = previous ? parse(previous.body) : {};
    const next = { ...old, ...body };
    if (body.references) next.references = [...new Set([...(old.references ?? []), ...body.references])].slice(0, 120);
    exec(`INSERT INTO papers VALUES (?, ?, ?)
      ON CONFLICT(doi) DO UPDATE SET body=excluded.body`, body.doi, serialize(next), at);
    return !previous;
  }
  return {
    close: () => db.close(),
    isSleeping: () => one("SELECT value FROM metadata WHERE key='sleeping'")?.value === '1',
    setSleeping(sleeping) {
      exec("INSERT OR REPLACE INTO metadata (key, value) VALUES ('sleeping', ?)", sleeping ? '1' : '0');
    },
    topics: topicList,
    papers: paperList,
    watchedPapers,
    addPaperWatch(paper) {
      const at = now();
      db.exec('BEGIN IMMEDIATE');
      try {
        putPaper(paper, at);
        const added = exec('INSERT OR IGNORE INTO watched_papers (doi, added) VALUES (?, ?)', paper.doi, at).changes > 0;
        db.exec('COMMIT');
        return added;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    notices: noticeList,
    offset: () => Number(one("SELECT value FROM metadata WHERE key='updateOffset'")?.value ?? 0),
    addTopic(topic) {
      return exec('INSERT OR IGNORE INTO topics (id, name, query, days) VALUES (?, ?, ?, ?)',
        topic.id, topic.name, topic.query, topic.days).changes > 0;
    },
    begin(id, mode, trigger) {
      exec('INSERT INTO runs (id, mode, trigger, status, started) VALUES (?, ?, ?, ?, ?)', id, mode, trigger, 'running', now());
    },
    audit,
    finish(id, status, report) {
      exec('UPDATE runs SET status=?, finished=?, report=? WHERE id=?', status, now(), serialize(report), id);
    },
    recover() {
      for (const { id } of query("SELECT id FROM runs WHERE status='running'")) {
        audit(id, 'Interrupted', { message: 'The previous process exited before completing the run.' });
        exec('UPDATE runs SET status=?, finished=? WHERE id=?', 'interrupted', now(), id);
      }
    },
    resolve(id) {
      return exec('UPDATE reviews SET resolved=? WHERE id=? AND resolved IS NULL', now(), id).changes > 0;
    },
    claimAlert(channel) {
      const cutoff = new Date(Date.now() - 120_000).toISOString();
      const uncertain = query("UPDATE alert_outbox SET status='unknown', updated=? WHERE channel=? AND status='sending' AND updated<? RETURNING run, notice", now(), channel, cutoff);
      for (const alert of uncertain) audit(alert.run, channelLabels[channel] + ' alert', { notice: alert.notice, status: 'unknown', message: 'Process stopped during delivery.' });
      const row = one("UPDATE alert_outbox SET status='sending', updated=? WHERE channel=? AND notice=(SELECT notice FROM alert_outbox WHERE channel=? AND status='pending' ORDER BY rowid LIMIT 1) RETURNING run, body", now(), channel, channel);
      return row && { run: row.run, ...parse(row.body) };
    },
    finishAlert(channel, alert, result) {
      exec("UPDATE alert_outbox SET status=?, updated=? WHERE channel=? AND notice=? AND status='sending'", result.status, now(), channel, alert.notice.id);
      audit(alert.run, channelLabels[channel] + ' alert', { notice: alert.notice.id, status: result.status, message: result.message });
    },
    commit(id, staged) {
      const at = now();
      const changes = { added: [], linked: [], notices: [], reviews: [], superseded: [], agenda: [] };
      db.exec('BEGIN IMMEDIATE');
      try {
        for (const paper of staged.bibliography) {
          if (!one('SELECT 1 FROM papers WHERE doi=?', paper.doi) && putPaper(paper, at)) changes.added.push(paper.doi);
        }
        for (const { topic, papers } of staged.discoveries) {
          exec('UPDATE topics SET scanned=? WHERE id=?', at, topic.id);
          for (const paper of papers) {
            if (putPaper(paper, at)) changes.added.push(paper.doi);
            const link = exec('INSERT OR IGNORE INTO topic_papers VALUES (?, ?, ?)', topic.id, paper.doi, paper.reason);
            if (link.changes) {
              changes.linked.push({ topic: topic.id, doi: paper.doi });
              const agenda = exec('INSERT OR IGNORE INTO agenda VALUES (?, ?, ?)', paper.doi, 'to_read', at);
              if (agenda.changes) changes.agenda.push({ doi: paper.doi, status: 'to_read' });
            }
          }
        }
        if (!staged.keepNoteIndex) exec('DELETE FROM notes');
        for (const note of staged.notes) exec(
          'INSERT INTO notes VALUES (?, ?) ON CONFLICT(path) DO UPDATE SET body=excluded.body',
          note.path, serialize(note),
        );
        for (const doi of staged.checked) exec('UPDATE watched_papers SET checked=? WHERE doi=?', at, doi);
        for (const notice of staged.notices) {
          const previous = one('SELECT body FROM notices WHERE id=?', notice.id);
          if (previous) notice.sources = [...new Set([...parse(previous.body).sources, ...notice.sources])].sort();
          const body = serialize(notice);
          if (previous?.body === body) continue;
          exec('INSERT INTO notices VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET body=excluded.body',
            notice.id, notice.doi, body);
          changes.notices.push(notice.id);
        }
        for (const review of staged.reviews) {
          const previous = one('SELECT body FROM reviews WHERE id=?', review.id);
          exec('INSERT INTO reviews VALUES (?, ?, NULL) ON CONFLICT(id) DO UPDATE SET body=excluded.body',
            review.id, serialize(review));
          if (!previous || parse(previous.body).superseded) {
            if (previous) exec('UPDATE reviews SET resolved=NULL WHERE id=?', review.id);
            changes.reviews.push(review.id);
            if (alertChannels.length && review.notice?.noticeDoi) {
              const paper = one('SELECT body FROM papers WHERE doi=?', review.notice.doi);
              const title = paper ? parse(paper.body).title : review.notice.doi;
              const payload = serialize({ notice: review.notice, title: title || review.notice.doi });
              for (const channel of alertChannels) {
                exec('INSERT OR IGNORE INTO alert_outbox VALUES (?, ?, ?, ?, ?, ?)',
                  channel, review.notice.id, id, payload, 'pending', at);
              }
            }
          }
        }
        const currentNotes = new Map(staged.notes.map(note => [note.path, note.digest]));
        const currentReviews = new Set(staged.reviews.map(review => review.id));
        if (!staged.keepNoteIndex) {
          for (const row of query('SELECT id, body FROM reviews WHERE resolved IS NULL')) {
            const review = parse(row.body);
            if (currentReviews.has(row.id) || currentNotes.get(review.path) === review.digest) continue;
            exec('UPDATE reviews SET body=?, resolved=? WHERE id=?', serialize({ ...review, superseded: true }), at, row.id);
            changes.superseded.push(row.id);
          }
        }
        for (const doi of staged.revisit) {
          const result = exec(`INSERT INTO agenda VALUES (?, ?, ?)
            ON CONFLICT(doi) DO UPDATE SET status=excluded.status WHERE agenda.status<>excluded.status`, doi, 'revisit', at);
          if (result.changes) changes.agenda.push({ doi, status: 'revisit' });
        }
        exec("INSERT INTO metadata VALUES ('updateOffset', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", String(staged.offset));
        const verified = {
          savedPapers: changes.added.filter(doi => one('SELECT 1 FROM papers WHERE doi=?', doi)).length,
          savedTasks: changes.reviews.filter(key => one('SELECT 1 FROM reviews WHERE id=?', key)).length,
          agenda: changes.agenda.filter(item => one('SELECT status FROM agenda WHERE doi=?', item.doi)?.status === item.status),
        };
        audit(id, 'Verified changes', { changes, verified });
        const report = { newPapers: changes.added.length, reviewTasks: changes.reviews.length,
          notices: changes.notices.length, agendaChanges: new Set(changes.agenda.map(item => item.doi)).size,
          errors: staged.errors, scanned: staged.scanned };
        exec('UPDATE runs SET status=?, finished=?, report=? WHERE id=?', staged.errors.length ? 'partial' : 'completed', at, serialize(report), id);
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    state() {
      return {
        topics: topicList(), papers: paperList(), notices: noticeList(), watchedPapers: watchedPapers(),
        notes: query('SELECT body FROM notes ORDER BY path').map(row => parse(row.body)),
        memberships: query('SELECT * FROM topic_papers'),
        reviews: query('SELECT body, resolved FROM reviews ORDER BY rowid DESC')
          .map(row => ({ ...parse(row.body), resolved: row.resolved })),
        agenda: query('SELECT * FROM agenda ORDER BY added DESC'),
        runs: query('SELECT * FROM runs ORDER BY rowid DESC LIMIT 25')
          .map(row => ({ ...row, report: row.report && parse(row.report) })),
        events: query('SELECT * FROM events ORDER BY id DESC LIMIT 90')
          .reverse().map(row => ({ ...row, detail: parse(row.detail) })),
      };
    },
    trace(id) {
      const run = one('SELECT * FROM runs WHERE id=?', id);
      return run && [run, ...query('SELECT * FROM events WHERE run=? ORDER BY id', id)
        .map(row => ({ ...row, detail: parse(row.detail) }))].map(serialize).join('\n') + '\n';
    },
  };
}
