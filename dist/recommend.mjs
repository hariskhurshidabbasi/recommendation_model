export function parseTags(text) {
  return [...new Set(text.toLowerCase().split(',').map(tag => tag.trim()).filter(Boolean))];
}

// Shared tags divided by all distinct tags across both clips.
export function similarity(first, second) {
  const allTags = new Set([...first, ...second]);
  if (allTags.size === 0) return 0;
  const shared = [...new Set(first)].filter(tag => second.includes(tag)).length;
  return shared / allTags.size;
}

export function recommend(current, videos, activity = {}, watched = new Set(), now = Date.now()) {
  const signals = videos.flatMap(video => {
    const entry = activity[video.id];
    if (!entry) return [];
    const ageInDays = Math.max(0, now - (entry.lastWatched ?? now)) / 86_400_000;
    const watch = (entry.completion ?? 0) / (1 + ageInDays / 7);
    const weight = entry.feedback === 'like' ? 1.6 + watch
      : entry.feedback === 'dislike' || entry.feedback === 'hidden' ? -1.6
      : watch;
    return [{ video, weight }];
  });
  const totalWeight = Math.max(1, signals.reduce((sum, signal) => sum + Math.abs(signal.weight), 0));
  return videos.filter(video => video.id !== current.id && activity[video.id]?.feedback !== 'hidden')
    .filter(video => current.topic || video.topic
      ? current.topic === video.topic
      : similarity(current.tags, video.tags) >= 0.25)
    .map(video => {
      const score = similarity(current.tags, video.tags);
      const affinity = signals.reduce((sum, signal) => {
        return sum + signal.weight * similarity(signal.video.tags, video.tags);
      }, 0) / totalWeight;
      const priority = score + 0.5 * affinity - 0.15 * (activity[video.id]?.completion ?? 0);
      return { video, score, priority };
    })
    .filter(item => (current.topic || item.priority > 0) && activity[item.video.id]?.feedback !== 'dislike')
    .sort((a, b) =>
      Number(watched.has(a.video.id)) - Number(watched.has(b.video.id))
      || Number(b.score >= 0.8) - Number(a.score >= 0.8)
      || b.priority - a.priority
    );
}

// Keep the feed on clips with at least 80% tag overlap whenever available.
export function nextVideo(ranked, watched) {
  return ranked.find(item => !watched.has(item.video.id));
}

export function prioritizeVideos(preferred, catalog) {
  const suggestions = new Map();
  for (const video of [...preferred, ...catalog]) {
    if (!suggestions.has(video.id)) suggestions.set(video.id, video);
  }
  return [...suggestions.values()];
}

export function completedWatches(videos, activity) {
  const finishedAt = video => {
    const entry = activity[video.id];
    return entry?.finishedAt ?? (entry?.completion >= 0.98 ? entry.lastWatched : 0) ?? 0;
  };
  return videos.filter(video => finishedAt(video) > 0)
    .sort((a, b) => finishedAt(b) - finishedAt(a));
}

export function uploadTime(video) {
  return Number.isFinite(video.addedAt) ? video.addedAt : Date.parse(video.publishedAt);
}

export function recentUploads(videos) {
  return videos.filter(video => Number.isFinite(uploadTime(video)))
    .sort((a, b) => uploadTime(b) - uploadTime(a));
}

const relativeTime = new Intl.RelativeTimeFormat('en', { numeric: 'always' });

export function uploadAge(video, now = Date.now()) {
  const uploaded = uploadTime(video);
  if (!Number.isFinite(uploaded)) return '';
  const elapsed = Math.max(0, now - uploaded) / 1000;
  for (const [unit, seconds] of [
    ['year', 31_536_000], ['month', 2_592_000], ['week', 604_800],
    ['day', 86_400], ['hour', 3600], ['minute', 60],
  ]) {
    if (elapsed >= seconds) return relativeTime.format(-Math.floor(elapsed / seconds), unit);
  }
  return 'Just now';
}

export function measureWatchActivity(videos, sessions, now = Date.now()) {
  const topics = new Set(videos.map(video => video.topic).filter(Boolean));
  return sessions.map(session => {
    const fraction = Math.min(1, session.seconds / session.duration);
    const age = Math.max(0, now - session.lastWatched) / 86_400_000;
    const weight = topics.has(session.topic) && session.duration > 0 ? fraction * 2 ** (-age) : 0;
    return { ...session, fraction, weight };
  });
}

// Home uses recent viewing sessions to estimate topic interest, then fills a mixed feed.
export function recommendHome(videos, sessions, limit = 30, now = Date.now()) {
  const byTopic = new Map();
  for (const video of videos) {
    if (!video.topic) continue;
    if (!byTopic.has(video.topic)) byTopic.set(video.topic, []);
    byTopic.get(video.topic).push(video);
  }
  const interests = new Map();
  const views = new Map();
  for (const { topic, id, weight } of measureWatchActivity(videos, sessions, now)) {
    if (weight <= 0) continue;
    interests.set(topic, (interests.get(topic) ?? 0) + weight);
    views.set(id, (views.get(id) ?? 0) + weight);
  }
  const total = [...interests.values()].reduce((sum, value) => sum + value, 0);
  if (total <= 0 || limit <= 0) return [];
  const watchedVideos = videos.filter(video => views.has(video.id));
  const groups = [...byTopic].map(([topic, candidates]) => ({
    topic,
    weight: (interests.get(topic) ?? 0) / total,
    shown: 0,
    candidates: candidates.map(video => ({
      video,
      score: watchedVideos.filter(seed => seed.topic === topic).reduce((sum, seed) =>
        sum + similarity(video.tags, seed.tags) * views.get(seed.id), 0),
    })).sort((a, b) =>
      Number(views.has(a.video.id)) - Number(views.has(b.video.id)) || b.score - a.score),
  }));
  groups.sort((a, b) => b.weight - a.weight);
  const [primary, ...others] = groups;
  if (primary.weight > 0.8 && others.length) {
    const remainingWeight = 1 - primary.weight;
    primary.weight = 0.8;
    for (const group of others) {
      group.weight = remainingWeight > 0 ? 0.2 * group.weight / remainingWeight : 0.2 / others.length;
    }
  }
  const ranked = [];
  while (ranked.length < limit) {
    // Fill the topic furthest below its intended share at this position.
    const group = groups.filter(item => item.shown < item.candidates.length)
      .reduce((best, item) => {
        const deficit = candidate => candidate.weight * (ranked.length + 1) - candidate.shown;
        return !best || deficit(item) > deficit(best) ? item : best;
      }, null);
    if (!group) break;
    ranked.push(group.candidates[group.shown++].video);
  }
  return ranked;
}
