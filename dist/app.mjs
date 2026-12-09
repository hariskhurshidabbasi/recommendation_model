import { parseTags, recommend, nextVideo, prioritizeVideos, completedWatches, recentUploads, uploadAge } from './recommend.mjs';
import { samples } from './samples.mjs';

const get = id => document.getElementById(id);
const player = get('player');
const files = get('files');
const tags = get('tags');
const watched = new Set();
const previews = new Map();
const activityKey = 'next-clip-activity-v3';
const profileKey = 'next-clip-profile-v3';
const activity = Object.create(null);
const comments = Object.create(null);
try {
  Object.assign(comments, JSON.parse(localStorage.getItem('next-clip-comments')) ?? {});
} catch {
  // Comments remain available during this session.
}
const categories = ['AI', 'Cricket', 'Islamic', 'Music', 'Tourism', 'Funny', 'Entertainment', 'Science', 'Wildlife', 'Waterfalls', 'Flowers'];
let watchTopic = 'All';
let profile = crypto.randomUUID();
try {
  Object.assign(activity, JSON.parse(localStorage.getItem(activityKey)) ?? {});
  profile = localStorage.getItem(profileKey) || profile;
  localStorage.setItem(profileKey, profile);
} catch {
  // Recommendations can still learn during this session.
}
let videos = [];
let current;
let playerUrl;
let database;
const libraryPageSize = 30;
let activeTopic = 'All';
let homeIds = [];
let watchSession;
let lastLoggedSeconds = 0;
let resumeCredit = 0;
let pendingWatch = Promise.resolve();
let libraryLimit = libraryPageSize;
let onlinePlayer;
let onlineTimer;
let onlineSeconds = 0;
let youtubeApi;
let endScreenKey = '';

const profileHeader = { 'X-Next-Clip-Profile': profile };
let homeRequest = 0;

async function loadHome() {
  const request = ++homeRequest;
  try {
    const response = await fetch('./api/home', { headers: profileHeader });
    if (!response.ok) throw new Error('Home unavailable');
    const { ids } = await response.json();
    if (request !== homeRequest || ids.join(',') === homeIds.join(',')) return;
    homeIds = ids;
    if (activeTopic === 'All' || (current && ['All', 'For you'].includes(watchTopic))) refreshLists();
  } catch {
    if (activeTopic === 'All') showStatus('Personalized ranking is unavailable. You can still browse all videos.');
  }
}

function personalizedVideos() {
  const byId = new Map(videos.map(video => [video.id, video]));
  const feed = homeIds.length ? homeIds.map(id => byId.get(id)) : videos.filter(video => video.topic === 'Music');
  return feed.filter(video => video && !['dislike', 'hidden'].includes(activity[video.id]?.feedback));
}

function putRankingRows(id, rows) {
  get(id).replaceChildren(...rows.map(values => {
    const row = document.createElement('tr');
    for (const value of values) {
      const cell = document.createElement('td');
      cell.textContent = value;
      row.append(cell);
    }
    return row;
  }));
}

async function showRankingDetails() {
  const status = get('ranking-status');
  const refresh = get('ranking-refresh');
  const tables = get('ranking-tables');
  refresh.disabled = true;
  tables.hidden = true;
  status.textContent = 'Loading watch records…';
  try {
    recordWatch(true);
    await pendingWatch;
    const response = await fetch('./api/ranking-details', { headers: profileHeader });
    if (!response.ok) throw new Error('Ranking details unavailable');
    const { ids, watches } = await response.json();
    const catalog = new Map(videos.map(video => [video.id, video]));
    const topics = new Map();
    function getTopic(name) {
      if (!topics.has(name)) topics.set(name, { videos: new Set(), seconds: 0, weight: 0, ranked: 0 });
      return topics.get(name);
    }
    for (const watch of watches) {
      const topic = getTopic(watch.topic);
      topic.videos.add(watch.id);
      topic.seconds += watch.seconds;
      topic.weight += watch.weight;
    }
    for (const id of ids) {
      const video = catalog.get(id);
      if (video) getTopic(video.topic).ranked++;
    }
    const total = watches.reduce((sum, watch) => sum + watch.weight, 0);
    putRankingRows('ranking-topics', [...topics].sort((a, b) => b[1].weight - a[1].weight)
      .map(([name, topic]) => [name, topic.videos.size, formatTime(topic.seconds),
        topic.weight.toFixed(3), total > 0 ? (topic.weight / total * 100).toFixed(1) + '%' : '0%', topic.ranked]));
    const dateTime = new Intl.DateTimeFormat('en-PK', { dateStyle: 'short', timeStyle: 'short' });
    putRankingRows('ranking-watches', watches.map(watch => [
      catalog.get(watch.id)?.title ?? watch.id, watch.topic,
      formatTime(watch.seconds) + ' / ' + formatTime(watch.duration),
      watch.weight.toFixed(3), dateTime.format(watch.lastWatched),
    ]));
    tables.hidden = watches.length === 0;
    status.textContent = ids.length ? 'Top 10 column shows the mix before any hidden videos are filtered out.'
      : 'Home is showing its default order until an eligible watch is recorded.';
  } catch {
    status.textContent = 'Could not load ranking details. Try Refresh data again.';
  } finally {
    refresh.disabled = false;
  }
}

get('ranking-open').addEventListener('click', () => {
  get('ranking-details').showModal();
  showRankingDetails();
});
get('ranking-refresh').addEventListener('click', showRankingDetails);

function logWatch(seconds, duration, force) {
  const played = Math.min(duration, seconds);
  if (played <= lastLoggedSeconds || (!force && lastLoggedSeconds > 0 && played - lastLoggedSeconds < 8)) return;
  lastLoggedSeconds = played;
  const session = watchSession;
  const save = fetch('./api/watch', {
    method: 'POST',
    headers: { ...profileHeader, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      session, id: current.id, topic: current.topic || 'Other', seconds: played, duration,
    }),
    keepalive: true,
  }).then(response => {
    if (!response.ok) throw new Error('Watch save failed');
  }).catch(() => {
    if (session === watchSession && played === lastLoggedSeconds) lastLoggedSeconds = 0;
  });
  pendingWatch = Promise.all([pendingWatch, save]).then(() => {});
}

function loadYouTube() {
  if (window.YT?.Player) return Promise.resolve(window.YT);
  if (!youtubeApi) {
    youtubeApi = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'https://www.youtube.com/iframe_api';
      const timeout = setTimeout(() => script.onerror(), 12000);
      window.onYouTubeIframeAPIReady = () => {
        clearTimeout(timeout);
        resolve(window.YT);
      };
      script.onerror = () => {
        clearTimeout(timeout);
        script.remove();
        youtubeApi = undefined;
        reject(new Error('YouTube player unavailable'));
      };
      document.head.append(script);
    });
  }
  return youtubeApi;
}

async function openOnline(video, play, startAt) {
  const container = get('online-player');
  const frame = document.createElement('iframe');
  frame.title = video.title;
  frame.allow = 'autoplay; encrypted-media; picture-in-picture';
  frame.allowFullscreen = true;
  frame.referrerPolicy = 'strict-origin-when-cross-origin';
  const options = new URLSearchParams({ enablejsapi: '1', origin: location.origin, playsinline: '1', rel: '0' });
  if (startAt > 0) options.set('start', String(Math.floor(startAt)));
  frame.src = 'https://www.youtube-nocookie.com/embed/' + video.youtube + '?' + options;
  container.replaceChildren(frame);
  try {
    const api = await loadYouTube();
    if (current !== video || !frame.isConnected) return;
    onlinePlayer = new api.Player(frame, {
      events: {
        onReady: event => {
          if (!frame.isConnected || !play) return;
          event.target.mute();
          event.target.playVideo();
        },
        onStateChange: event => {
          if (!frame.isConnected) return;
          clearInterval(onlineTimer);
          if (event.data === api.PlayerState.PLAYING) {
            onlineTimer = setInterval(() => {
              onlineSeconds += 1;
              recordWatch();
              updateEndScreen();
            }, 1000);
          }
          if (event.data === api.PlayerState.ENDED) onVideoEnded();
          if (event.data === api.PlayerState.PAUSED) {
            recordWatch(true);
            updateEndScreen();
            pendingWatch.then(loadHome);
          }
        },
        onError: () => {
          if (frame.isConnected) showStatus('This video could not play here. Use Watch on YouTube to open it.');
        },
      },
    });
  } catch {
    if (frame.isConnected) showStatus('Autoplay controls are unavailable. Press play in the video or open it on YouTube.');
  }
}

function saveActivity() {
  try {
    localStorage.setItem(activityKey, JSON.stringify(activity));
  } catch {
    // In-memory activity remains available until the page closes.
  }
}

function recordWatch(force = false, ended = false) {
  if (!current) return;
  const duration = current.youtube ? onlinePlayer?.getDuration?.() : player.duration;
  if (!Number.isFinite(duration) || duration <= 0) return;
  let seconds = onlineSeconds;
  if (!current.youtube) {
    for (let i = 0; i < player.played.length; i++) {
      seconds += player.played.end(i) - player.played.start(i);
    }
  }
  if (seconds < Math.min(1, duration * 0.25)) return;
  logWatch(seconds, duration, force);
  const entry = activity[current.id] ??= {};
  const completion = Math.min(1, seconds / duration);
  if (ended && seconds + resumeCredit >= duration * 0.95) {
    entry.finishedAt = Date.now();
  }
  const time = current.youtube ? onlinePlayer?.getCurrentTime?.() : player.currentTime;
  const position = time >= duration - 0.25 ? 0 : time;
  if (!force && entry.lastWatched && completion < (entry.completion ?? 0) + 0.1
    && Math.abs(position - (entry.position ?? 0)) < 5) return;
  if (Number.isFinite(position)) entry.position = position;
  if (Number.isFinite(time)) entry.watchedUntil = Math.min(duration, time);
  entry.duration = duration;
  entry.completion = Math.max(entry.completion ?? 0, completion);
  entry.lastWatched = Date.now();
  saveActivity();
}

function setFeedback(video, feedback) {
  const entry = activity[video.id] ??= {};
  entry.feedback = entry.feedback === feedback ? undefined : feedback;
  saveActivity();
  refreshLists();
}

function showStatus(message) {
  get('status').textContent = message;
  get('status').hidden = !message;
}

function openLibrary() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('next-clip', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('videos', { keyPath: 'id' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function libraryTransaction(mode, work) {
  return new Promise((resolve, reject) => {
    const transaction = database.transaction('videos', mode);
    const request = work(transaction.objectStore('videos'));
    transaction.oncomplete = () => resolve(request?.result);
    transaction.onabort = () => reject(transaction.error);
  });
}

function videoPreview(video) {
  if (previews.has(video.id)) return previews.get(video.id);
  const preview = new Promise(resolve => {
    const source = document.createElement('video');
    const localUrl = video.file ? URL.createObjectURL(video.file) : undefined;
    const timeout = setTimeout(() => finish(), 8000);

    function finish(result) {
      clearTimeout(timeout);
      source.removeAttribute('src');
      source.load();
      if (localUrl) URL.revokeObjectURL(localUrl);
      resolve(result);
    }

    source.muted = true;
    source.preload = 'auto';
    source.addEventListener('error', () => finish(), { once: true });
    source.addEventListener('loadeddata', () => {
      const canvas = document.createElement('canvas');
      canvas.width = 480;
      canvas.height = 270;
      const context = canvas.getContext('2d');
      if (!context || !source.videoWidth) return finish();
      const scale = Math.max(canvas.width / source.videoWidth, canvas.height / source.videoHeight);
      const width = source.videoWidth * scale;
      const height = source.videoHeight * scale;
      context.drawImage(source, (canvas.width - width) / 2, (canvas.height - height) / 2, width, height);
      finish({ poster: canvas.toDataURL('image/jpeg', 0.83), duration: source.duration });
    }, { once: true });
    source.src = localUrl ?? video.url;
  });
  previews.set(video.id, preview);
  return preview;
}

function formatTime(time) {
  const seconds = Math.floor(time);
  return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
}

function clipButton(video, recommended = false, fromHistory = false) {
  const row = document.createElement('li');
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'video-card';
  const cover = document.createElement('span');
  cover.className = 'cover';
  cover.setAttribute('aria-hidden', 'true');
  const playIcon = document.createElement('span');
  playIcon.className = 'play-icon';
  const duration = document.createElement('span');
  duration.className = 'duration';
  duration.hidden = true;
  cover.append(playIcon, duration);
  const progress = activity[video.id];
  const watchedUntil = progress?.watchedUntil ?? (progress?.position || (progress?.completion ?? 0) * progress?.duration);
  let timestamp;
  if (fromHistory && progress?.duration > 0 && Number.isFinite(watchedUntil)) {
    const bar = document.createElement('progress');
    bar.className = 'watch-progress';
    bar.max = progress.duration;
    bar.value = watchedUntil;
    cover.append(bar);
    timestamp = document.createElement('span');
    timestamp.className = 'watch-time';
    timestamp.textContent = formatTime(watchedUntil) + ' / ' + formatTime(progress.duration);
  }
  const title = document.createElement('span');
  title.className = 'card-title';
  title.textContent = video.title;
  button.append(cover, title);
  const previewSource = video.youtube
    ? Promise.resolve({ poster: 'https://i.ytimg.com/vi/' + video.youtube + '/hqdefault.jpg' })
    : videoPreview(video);
  previewSource.then(preview => {
    if (!preview) return;
    const poster = document.createElement('img');
    poster.alt = '';
    poster.loading = 'lazy';
    poster.src = preview.poster;
    poster.addEventListener('error', () => poster.remove(), { once: true });
    cover.prepend(poster);
    if (!Number.isFinite(preview.duration)) return;
    duration.textContent = formatTime(preview.duration);
    duration.hidden = false;
  });
  if (video.id === current?.id) button.setAttribute('aria-current', 'true');
  const metadata = [video.creator || video.topic, uploadAge(video)].filter(Boolean);
  if (metadata.length) {
    const byline = document.createElement('span');
    byline.className = 'byline';
    byline.textContent = metadata.join(' · ');
    button.append(byline);
  }
  if (timestamp) button.append(timestamp);
  button.addEventListener('click', () => {
    selectVideo(video, true, false, fromHistory);
  });
  row.append(button);
  if (recommended) {
    const dismiss = document.createElement('button');
    dismiss.type = 'button';
    dismiss.className = 'secondary dismiss';
    dismiss.textContent = 'Not interested';
    dismiss.setAttribute('aria-label', 'Not interested in ' + video.title);
    dismiss.addEventListener('click', () => {
      setFeedback(video, 'hidden');
      showStatus(video.title + ' was removed from recommendations. You can restore it from your library.');
    });
    row.append(dismiss);
  }
  return row;
}

function updateEndScreen(ranked) {
  const screen = get('end-screen');
  const duration = current?.youtube ? onlinePlayer?.getDuration?.() : player.duration;
  const time = current?.youtube ? onlinePlayer?.getCurrentTime?.() : player.currentTime;
  if (!Number.isFinite(duration) || duration <= 0 || !Number.isFinite(time)
    || duration - time > Math.min(12, duration * 0.3)) {
    screen.hidden = true;
    return;
  }
  const picks = (ranked ?? recommend(current, videos, activity, watched)).slice(0, 3);
  const key = picks.map(item => item.video.id).join(',');
  if (key !== endScreenKey) {
    get('end-cards').replaceChildren(...picks.map(item => clipButton(item.video)));
    endScreenKey = key;
  }
  screen.hidden = picks.length === 0;
}

function renderWatchTabs() {
  const creator = current.channelName || current.creator;
  const tabs = [['All', 'All']];
  if (creator) tabs.push(['Channel', 'From ' + creator]);
  if (current.topic) tabs.push(['Topic', current.topic]);
  tabs.push(['Related', 'Related'], ['For you', 'For you'], ['Recent', 'Recently uploaded'], ['Watched', 'Watched']);
  get('watch-topics').replaceChildren(...tabs.map(([key, label]) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'secondary';
    button.textContent = label;
    button.dataset.filter = key;
    button.addEventListener('click', () => {
      watchTopic = key;
      refreshLists();
      get('queue').scrollTop = 0;
      if (['All', 'For you'].includes(key)) {
        recordWatch(true);
        pendingWatch.then(loadHome);
      }
    });
    return button;
  }));
}

function refreshLists() {
  const ranked = current ? recommend(current, videos, activity, watched) : [];
  updateEndScreen(ranked);
  let suggestions = [];
  if (current) {
    const available = videos.filter(video => !['dislike', 'hidden'].includes(activity[video.id]?.feedback));
    const related = ranked.map(({ video }) => video);
    let results;
    if (watchTopic === 'All') {
      results = prioritizeVideos(personalizedVideos(), [...related, ...available]);
    } else if (watchTopic === 'For you') {
      results = personalizedVideos().filter(video => video.id !== current.id);
    } else if (watchTopic === 'Related') {
      results = related;
    } else if (watchTopic === 'Channel') {
      results = available.filter(video => (video.channel || video.creator) === (current.channel || current.creator));
    } else if (watchTopic === 'Topic') {
      results = available.filter(video => video.topic === current.topic);
    } else if (watchTopic === 'Watched') {
      results = completedWatches(videos, activity);
    } else {
      results = recentUploads(available);
    }
    suggestions = results.filter(video => ['Watched', 'Recent'].includes(watchTopic) || video.id !== current.id)
      .map(video => clipButton(video, watchTopic !== 'Watched'));
  }
  get('queue').replaceChildren(...suggestions);
  for (const button of get('watch-topics').children) {
    button.setAttribute('aria-pressed', String(button.dataset.filter === watchTopic));
  }
  const query = get('search').value.trim().toLowerCase();
  const matchingVideos = videos.filter(video => [video.title, video.creator, video.topic]
    .some(value => value?.toLowerCase().includes(query)));
  const library = activeTopic === 'All'
    ? (query ? matchingVideos : prioritizeVideos(personalizedVideos(), matchingVideos))
    : matchingVideos.filter(video => video.topic === activeTopic);
  for (const button of get('topics').children) {
    button.setAttribute('aria-pressed', String(button.textContent === activeTopic));
  }
  get('library').replaceChildren(...library.slice(0, libraryLimit).map(video => clipButton(video)));
  get('more').hidden = library.length <= libraryLimit;
  get('library-empty').hidden = library.length > 0;
  refreshHistory();
  get('count').textContent = library.length;
  get('next').disabled = !nextVideo(ranked, watched);
  const feedback = current && activity[current.id]?.feedback;
  get('like').setAttribute('aria-pressed', String(feedback === 'like'));
  get('dislike').setAttribute('aria-pressed', String(feedback === 'dislike'));
  get('restore').hidden = feedback !== 'hidden';
  const hint = get('hint');
  hint.hidden = suggestions.length > 0;
  hint.textContent = watchTopic === 'Watched' ? 'Finished videos will appear here.' : 'No videos in this filter yet.';
}

function refreshComments() {
  const entries = comments[current.id] ?? [];
  get('comment-count').textContent = entries.length || '';
  get('comment-list').replaceChildren(...entries.map(entry => {
    const item = document.createElement('li');
    const author = document.createElement('strong');
    author.textContent = 'You';
    const body = document.createElement('p');
    body.textContent = entry;
    item.append(author, body);
    return item;
  }));
}

get('comment-form').addEventListener('submit', event => {
  event.preventDefault();
  const field = get('comment-text');
  const text = field.value.trim();
  if (!current || !text) return;
  const entries = comments[current.id] ??= [];
  entries.unshift(text);
  try {
    localStorage.setItem('next-clip-comments', JSON.stringify(comments));
  } catch {
    showStatus('Comment added for this session. Browser storage is unavailable.');
  }
  field.value = '';
  refreshComments();
});

function refreshHistory() {
  const history = videos.filter(video => activity[video.id]?.lastWatched)
    .sort((a, b) => activity[b.id].lastWatched - activity[a.id].lastWatched);
  get('history-list').replaceChildren(...history.map(video => clipButton(video, false, true)));
  get('history-empty').hidden = history.length > 0;
}

function selectVideo(video, play = false, keepHistory = false, resume = false) {
  recordWatch(true);
  if (current) pendingWatch.then(loadHome);
  const startAt = resume ? activity[video.id]?.position ?? 0 : 0;
  const previous = activity[video.id];
  resumeCredit = startAt > 0 ? Math.min(startAt, (previous?.completion ?? 0) * (previous?.duration ?? 0)) : 0;
  get('end-screen').hidden = true;
  clearInterval(onlineTimer);
  get('online-player').replaceChildren();
  onlinePlayer?.destroy?.();
  onlinePlayer = undefined;
  onlineSeconds = 0;
  if (!keepHistory) watched.clear();
  watched.add(video.id);
  current = video;
  watchTopic = 'All';
  renderWatchTabs();
  get('comment-text').value = '';
  refreshComments();
  watchSession = crypto.randomUUID();
  lastLoggedSeconds = 0;
  if (playerUrl) URL.revokeObjectURL(playerUrl);
  playerUrl = video.file ? URL.createObjectURL(video.file) : undefined;
  showStatus('');
  player.removeAttribute('poster');
  player.hidden = Boolean(video.youtube);
  player.onloadedmetadata = null;
  get('online-player').hidden = !video.youtube;
  get('end-screen').classList.toggle('online-end-screen', Boolean(video.youtube));
  const sourceLink = get('source-link');
  sourceLink.hidden = !video.youtube;
  if (video.youtube) {
    sourceLink.href = 'https://www.youtube.com/watch?v=' + video.youtube;
    player.removeAttribute('src');
    player.load();
    openOnline(video, play, startAt);
  } else {
    videoPreview(video).then(preview => {
      if (current === video && preview) player.poster = preview.poster;
    });
    if (startAt > 0) {
      player.onloadedmetadata = () => {
        player.currentTime = Math.min(startAt, player.duration);
      };
    }
    player.src = playerUrl ?? video.url;
  }
  get('watch-player').hidden = false;
  get('watch-layout').hidden = false;
  get('recommendations').hidden = false;
  get('browse').hidden = true;
  get('watch-history').hidden = true;
  get('details').hidden = false;
  get('title').textContent = video.title;
  tags.value = video.tags.join(', ');
  get('tag-form').hidden = !video.file;
  refreshLists();
  get('queue').scrollTop = 0;
  get('watch-player').scrollIntoView({ block: 'start' });
  if (play && !video.youtube) player.play().catch(() => {});
}

function playNext() {
  if (!current) return;
  recordWatch(true);
  const match = nextVideo(recommend(current, videos, activity, watched), watched);
  if (match) selectVideo(match.video, true, true);
}

function onVideoEnded() {
  recordWatch(true, true);
  if (get('autoplay').checked) playNext();
  refreshLists();
}
player.addEventListener('ended', onVideoEnded);
player.addEventListener('timeupdate', () => {
  if (current?.youtube) return;
  recordWatch();
  updateEndScreen();
});
player.addEventListener('pause', () => {
  recordWatch(true);
  refreshLists();
  if (!current?.youtube) pendingWatch.then(loadHome);
});
window.addEventListener('pagehide', () => recordWatch(true));
player.addEventListener('error', () => showStatus('This clip could not play. Try an MP4 encoded with H.264 or a WebM.'));
get('next').addEventListener('click', playNext);
get('history-link').addEventListener('click', event => {
  recordWatch(true);
  if (current && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) {
    event.preventDefault();
    history.replaceState(null, '', '#watch-history');
    location.reload();
    return;
  }
  refreshHistory();
});
get('search').addEventListener('input', () => {
  libraryLimit = libraryPageSize;
  refreshLists();
});
get('more').addEventListener('click', () => {
  libraryLimit += libraryPageSize;
  refreshLists();
});
get('like').addEventListener('click', () => setFeedback(current, 'like'));
get('dislike').addEventListener('click', () => setFeedback(current, 'dislike'));
get('restore').addEventListener('click', () => setFeedback(current, 'hidden'));

files.addEventListener('change', async () => {
  const selected = [...files.files];
  files.value = '';
  if (!selected.length) return;
  files.disabled = true;
  const additions = selected.map(file => {
    const title = file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ');
    const words = title.toLowerCase().match(/\p{L}[\p{L}\p{N}]*/gu) ?? [];
    const tags = [...new Set(words.filter(word => !['video', 'clip', 'reel', 'copy'].includes(word)))];
    return { id: crypto.randomUUID(), file, title, tags, addedAt: Date.now() };
  });
  try {
    await libraryTransaction('readwrite', store => {
      for (const video of additions) store.add(video);
    });
    videos.push(...additions);
    selectVideo(additions[0], true);
    showStatus(additions.length + (additions.length === 1 ? ' clip added.' : ' clips added.'));
  } catch {
    showStatus('Could not save the clips. Check browser storage space and try again.');
  } finally {
    files.disabled = false;
  }
});

get('tag-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (!current) return;
  const video = current;
  const draft = tags.value;
  const updated = { ...video, tags: parseTags(draft) };
  try {
    await libraryTransaction('readwrite', store => store.put(updated));
    const libraryVideo = videos.find(item => item.id === video.id);
    libraryVideo.tags = updated.tags;
    if (current.id === video.id && tags.value === draft) {
      tags.value = updated.tags.join(', ');
    }
    refreshLists();
    showStatus('Tags saved.');
  } catch {
    showStatus('Could not save tags. Try again.');
  }
});

videos = [...samples];
for (const topic of ['All', ...categories]) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'secondary';
  button.textContent = topic;
  button.addEventListener('click', () => {
    activeTopic = topic;
    libraryLimit = libraryPageSize;
    refreshLists();
    if (topic === 'All') {
      recordWatch(true);
      pendingWatch.then(loadHome);
    }
  });
  get('topics').append(button);
}
player.muted = true;
refreshLists();
loadHome();
files.disabled = true;
try {
  database = await openLibrary();
  const savedVideos = await libraryTransaction('readonly', store => store.getAll());
  savedVideos.sort((a, b) => a.addedAt - b.addedAt);
  videos.push(...savedVideos);
  refreshLists();
  files.disabled = false;
} catch {
  showStatus('Sample clips are available. Browser storage is unavailable for new uploads.');
}
