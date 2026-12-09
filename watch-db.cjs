const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const path = require('node:path');
const run = promisify(execFile);
const database = process.env.NEXT_CLIP_DB ?? path.join(__dirname, 'watch-history.sqlite');

const schema = `
CREATE TABLE IF NOT EXISTS watch_sessions (
  profile_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  video_id TEXT NOT NULL,
  topic TEXT NOT NULL,
  played_seconds REAL NOT NULL,
  duration REAL NOT NULL,
  last_watched INTEGER NOT NULL,
  PRIMARY KEY (profile_id, session_id)
);
CREATE INDEX IF NOT EXISTS watch_sessions_profile_time
  ON watch_sessions(profile_id, last_watched);
`;

// SQLite hex literals encode input as data even when it contains quotes.
const value = text => "CAST(X'" + Buffer.from(text).toString('hex') + "' AS TEXT)";

async function query(sql) {
  const { stdout } = await run('sqlite3', [
    '-batch', '-bail', '-noheader', '-separator', '|', '-cmd', '.timeout 5000', database, sql,
  ], { windowsHide: true, timeout: 8000 });
  return stdout.trim();
}

let ready;
function initialize() {
  ready ??= query(schema).catch(error => {
    ready = undefined;
    throw error;
  });
  return ready;
}

async function saveWatch(profile, event, now = Date.now()) {
  await initialize();
  const { session, id, topic, seconds, duration } = event;
  await query(`
INSERT INTO watch_sessions VALUES (
  ${value(profile)}, ${value(session)}, ${value(id)}, ${value(topic)}, ${seconds}, ${duration}, ${now}
)
ON CONFLICT(profile_id, session_id) DO UPDATE SET
  played_seconds = excluded.played_seconds,
  duration = excluded.duration,
  last_watched = MAX(watch_sessions.last_watched, excluded.last_watched)
WHERE excluded.played_seconds > watch_sessions.played_seconds
  AND excluded.video_id = watch_sessions.video_id;
`);
}

async function recentWatches(profile, now = Date.now()) {
  await initialize();
  const result = await query(`
WITH daily_sessions AS (
  SELECT video_id, topic, played_seconds, duration,
    MAX(last_watched) OVER daily AS latest_watch,
    ROW_NUMBER() OVER (
      PARTITION BY video_id, topic, date(last_watched / 1000, 'unixepoch', '+5 hours')
      ORDER BY played_seconds / duration DESC, last_watched DESC
    ) AS best_watch
  FROM watch_sessions
  WHERE profile_id = ${value(profile)} AND last_watched >= ${now - 7 * 86_400_000}
  WINDOW daily AS (PARTITION BY video_id, topic, date(last_watched / 1000, 'unixepoch', '+5 hours'))
)
SELECT video_id, topic, played_seconds, duration, latest_watch
FROM daily_sessions
WHERE best_watch = 1
ORDER BY latest_watch DESC
LIMIT 200;
`);
  if (!result) return [];
  return result.split(/\r?\n/).map(row => {
    const [id, topic, seconds, duration, lastWatched] = row.split('|');
    return { id, topic, seconds: Number(seconds), duration: Number(duration), lastWatched: Number(lastWatched) };
  });
}

module.exports = { saveWatch, recentWatches };
