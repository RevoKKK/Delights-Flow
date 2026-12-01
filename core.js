import {
  transposeKey,
  shouldUseFlats,
  getChordsForKey,
  renderSongHtml,
  convertChordsOverLyrics,
  extractPlainLyrics
} from './parser.js';

import {
  loadChordDatabase,
  getChordPositions,
  renderChordSvg,
  renderUnknownChordSvg
} from './chords.js';

export const APP_VERSION = 'v1.0.0';

// ============================================================
// 1. FIREBASE & GOOGLE IDENTITY CONFIG (Re-paste your project keys here)
// ============================================================
 const firebaseConfig = {
    apiKey: "AIzaSyA6roWDHdfjdaeoEE2MZQvZ_TQLHnl-v_8",
    authDomain: "delights-chords.firebaseapp.com",
    projectId: "delights-chords",
    storageBucket: "delights-chords.firebasestorage.app",
    messagingSenderId: "842865109891",
    appId: "1:842865109891:web:6f43421eaed79fe316a4b6"
  };

// Web Client ID from Firebase Auth -> Sign-in method -> Google -> Web SDK configuration
const GOOGLE_CLIENT_ID = '842865109891-rndlbk6icdjj1bi3gdcqpor394ou811s.apps.googleusercontent.com';

const STORAGE_SONGS_KEY = 'delights_chords_songs_v1';
const STORAGE_PREFS_KEY = 'delights_chords_prefs_v1';
const STORAGE_OWNER_KEY = 'delights_chords_owner_v1';

// ============================================================
// 2. APPLICATION STATE
// ============================================================
const state = {
  songs: [],
  view: 'library', // 'library' | 'song' | 'editor'
  currentSongId: null,
  sharedSong: null,
  editingSongId: null,

  // Library filters
  search: '',
  onlyFav: false,
  selectedTag: '',
  sortBy: 'updated',

  // Performance view state
  viewTranspose: 0,
  viewCapo: 0,
  viewScrollSpeed: 30,
  showChordsBar: true,
  twoCol: false,

  // Chord modal state
  modalChordName: '',
  modalPositions: [],
  modalVoicingIndex: 0,

  // Auto-scroll state
  scrolling: false,
  countdownTimer: null,
  scrollRaf: null,
  scrollLastTs: 0,
  scrollCarry: 0,
  wakeLock: null,

  // User preferences
  prefs: {
    fontSize: 17,
    showChordsBar: true,
    countdown: true
  },

  // Firebase & GIS runtime handles
  fbReady: false,
  fbError: '',
  fb: null,
  auth: null,
  db: null,
  user: null,
  unsubSongs: null,
  gisInitialized: false,
  gisRetryTimer: null
};

// ============================================================
// 3. DOM HELPERS
// ============================================================
const $ = id => document.getElementById(id);

let toastTimer = null;
function showToast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
}

function setAuthStatus(msg = '') {
  const box = $('authStatusBox');
  if (!msg) {
    box.textContent = '';
    box.classList.add('hidden');
    return;
  }
  box.textContent = msg;
  box.classList.remove('hidden');
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function generateId() {
  if (crypto?.randomUUID) return crypto.randomUUID().slice(0, 12);
  return 's_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

function isFirebaseConfigured() {
  return Boolean(
    FIREBASE_CONFIG.apiKey &&
    !FIREBASE_CONFIG.apiKey.startsWith('YOUR_') &&
    FIREBASE_CONFIG.projectId &&
    !FIREBASE_CONFIG.projectId.startsWith('YOUR_')
  );
}

function isGoogleClientConfigured() {
  return Boolean(
    GOOGLE_CLIENT_ID &&
    !GOOGLE_CLIENT_ID.startsWith('YOUR_') &&
    GOOGLE_CLIENT_ID.includes('.apps.googleusercontent.com')
  );
}

function isSettingsOpen() {
  return !$('modalSettings').classList.contains('hidden');
}

// ============================================================
// 4. LOCAL STORAGE & PREFERENCES
// ============================================================
function loadLocalData() {
  try {
    const rawSongs = localStorage.getItem(STORAGE_SONGS_KEY);
    if (rawSongs) {
      const parsed = JSON.parse(rawSongs);
      if (Array.isArray(parsed)) state.songs = parsed.map(normalizeSong);
    }
  } catch (e) {
    console.warn('Could not read local songs:', e);
  }

  try {
    const rawPrefs = localStorage.getItem(STORAGE_PREFS_KEY);
    if (rawPrefs) {
      state.prefs = { ...state.prefs, ...JSON.parse(rawPrefs) };
    }
  } catch (e) {
    console.warn('Could not read local prefs:', e);
  }

  applyFontSize();
  $('prefShowChordsBar').checked = state.prefs.showChordsBar;
  $('prefCountdown').checked = state.prefs.countdown;
}

function saveLocalSongs() {
  try {
    localStorage.setItem(STORAGE_SONGS_KEY, JSON.stringify(state.songs));
  } catch (e) {
    console.warn('Failed to save songs locally:', e);
  }
}

function savePrefs() {
  try {
    localStorage.setItem(STORAGE_PREFS_KEY, JSON.stringify(state.prefs));
  } catch (e) {
    console.warn('Failed to save prefs:', e);
  }
}

function getStoredOwnerUid() {
  try {
    return localStorage.getItem(STORAGE_OWNER_KEY) || '';
  } catch {
    return '';
  }
}

function setStoredOwnerUid(uid) {
  try {
    if (uid) localStorage.setItem(STORAGE_OWNER_KEY, uid);
    else localStorage.removeItem(STORAGE_OWNER_KEY);
  } catch {}
}

function applyFontSize() {
  const clamped = Math.max(12, Math.min(28, Number(state.prefs.fontSize) || 17));
  state.prefs.fontSize = clamped;
  document.documentElement.style.setProperty('--sheet-font-size', `${clamped}px`);
}

function normalizeSong(raw = {}) {
  return {
    id: String(raw.id || generateId()),
    title: String(raw.title || 'Untitled Song').trim(),
    artist: String(raw.artist || '').trim(),
    tags: Array.isArray(raw.tags)
      ? raw.tags.map(t => String(t).trim()).filter(Boolean)
      : [],
    favorite: Boolean(raw.favorite),
    key: String(raw.key || 'G').trim(),
    capo: Math.max(0, Math.min(11, Number(raw.capo) || 0)),
    transposeOffset: Math.max(-11, Math.min(11, Number(raw.transposeOffset) || 0)),
    bpm: raw.bpm ? Number(raw.bpm) : null,
    strumming: String(raw.strumming || '').trim(),
    tuning: String(raw.tuning || 'Standard').trim(),
    notes: String(raw.notes || '').trim(),
    scrollSpeed: Math.max(1, Math.min(100, Number(raw.scrollSpeed) || 30)),
    content: String(raw.content || ''),
    isPublic: Boolean(raw.isPublic),
    updatedAt: Number(raw.updatedAt) || Date.now()
  };
}

// ============================================================
// 5. FIREBASE INIT, DIRECT GIS AUTH & FIRESTORE SYNC
// ============================================================
async function initFirebase() {
  if (!isFirebaseConfigured()) {
    $('firebaseUnconfiguredNotice').classList.remove('hidden');
    $('authSignedOut').classList.add('hidden');
    $('authSignedIn').classList.add('hidden');
    updateSyncPill();
    return;
  }

  $('firebaseUnconfiguredNotice').classList.add('hidden');
  updateAuthUI();

  try {
    const [appMod, authMod, fsMod] = await Promise.all([
      import('https://www.gstatic.com/firebasejs/11.0.2/firebase-app.js'),
      import('https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js'),
      import('https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js')
    ]);

    const app = appMod.initializeApp(FIREBASE_CONFIG);
    const auth = authMod.getAuth(app);

    let db;
    try {
      db = fsMod.initializeFirestore(app, {
        localCache: fsMod.persistentLocalCache({
          tabManager: fsMod.persistentMultipleTabManager()
        })
      });
    } catch {
      db = fsMod.getFirestore(app);
    }

    state.fb = { authMod, fsMod };
    state.auth = auth;
    state.db = db;
    state.fbReady = true;
    state.fbError = '';
    setAuthStatus('');

    authMod.onAuthStateChanged(auth, async user => {
      state.user = user || null;
      updateAuthUI();
      updateSyncPill();

      if (user) {
        setAuthStatus('');
        await startCloudSync(user.uid);
      } else {
        stopCloudSync();
      }
    });
  } catch (err) {
    console.warn('Firebase init failed:', err);
    state.fbError = err?.message || 'Could not connect to Firebase.';
    setAuthStatus(`Cloud Sync unavailable: ${state.fbError}`);
    updateAuthUI();
    updateSyncPill();
  }
}

function clearGisRetry() {
  if (state.gisRetryTimer) {
    clearInterval(state.gisRetryTimer);
    state.gisRetryTimer = null;
  }
}

function reloadGisScript() {
  if (document.querySelector('script[data-gis-reload="1"]')) return;
  const s = document.createElement('script');
  s.src = 'https://accounts.google.com/gsi/client';
  s.async = true;
  s.defer = true;
  s.dataset.gisReload = '1';
  document.head.appendChild(s);
}

function renderGoogleButton() {
  clearGisRetry();
  const container = $('gisBtnContainer');
  if (!container || state.user || !isFirebaseConfigured() || !isSettingsOpen()) return;

  if (window.location.protocol === 'file:') {
    container.innerHTML = '';
    setAuthStatus('Google Sign-In requires https:// (GitHub Pages) or http://localhost — it cannot run from file://.');
    return;
  }

  if (!isGoogleClientConfigured()) {
    container.innerHTML = '';
    setAuthStatus('Set GOOGLE_CLIENT_ID in core.js (your Firebase Web Client ID) to show the Google Sign-In button.');
    return;
  }

  const mount = () => {
    if (!window.google?.accounts?.id) return false;
    if (!isSettingsOpen() || state.user) return true;

    try {
      if (!state.gisInitialized) {
        window.google.accounts.id.initialize({
          client_id: GOOGLE_CLIENT_ID,
          callback: handleGisCredential,
          auto_select: false
        });
        state.gisInitialized = true;
      }

      container.innerHTML = '';
      const width = Math.min(280, Math.max(200, Math.floor(container.clientWidth) || 260));
      window.google.accounts.id.renderButton(container, {
        theme: 'filled_black',
        size: 'large',
        width,
        text: 'continue_with'
      });

      if (!state.fbError) setAuthStatus('');
      return true;
    } catch (err) {
      console.error('GIS renderButton failed:', err);
      setAuthStatus(`Google Sign-In button error: ${err.message}`);
      return true;
    }
  };

  if (mount()) return;

  container.innerHTML = '<span class="modal-hint">Loading Google Sign-In…</span>';
  let attempts = 0;
  state.gisRetryTimer = setInterval(() => {
    attempts++;
    if (mount()) {
      clearGisRetry();
      return;
    }
    if (attempts >= 20) {
      clearGisRetry();
      container.innerHTML = '<button type="button" id="btnRetryGis" class="btn btn-ghost btn-sm">Retry Google Sign-In</button>';
      $('btnRetryGis')?.addEventListener('click', () => {
        reloadGisScript();
        renderGoogleButton();
      });
      setAuthStatus('Google Sign-In script took too long to load. Check your connection or use Email & Password below.');
    }
  }, 400);
}

async function handleGisCredential(response) {
  if (!response?.credential) {
    setAuthStatus('Google Sign-In did not return a credential.');
    return;
  }
  if (!state.fbReady) {
    setAuthStatus('Firebase is still connecting. Please try again in a moment.');
    return;
  }

  try {
    setAuthStatus('');
    const { GoogleAuthProvider, signInWithCredential } = state.fb.authMod;
    const cred = GoogleAuthProvider.credential(response.credential);
    await signInWithCredential(state.auth, cred);
    showToast('Signed in with Google');
    closeModal('modalSettings');
  } catch (err) {
    console.error('GIS sign-in error:', err);
    const code = err?.code || err?.message || 'Unknown error';
    setAuthStatus(`Google Sign-In failed (${code}). Check Firebase Authorized Domains and Google Cloud Authorized JavaScript Origins.`);
    showToast('Google sign-in failed');
  }
}

function updateAuthUI() {
  const configured = isFirebaseConfigured();
  const signedIn = Boolean(state.user);

  $('firebaseUnconfiguredNotice').classList.toggle('hidden', configured);
  $('authSignedOut').classList.toggle('hidden', !configured || signedIn);
  $('authSignedIn').classList.toggle('hidden', !configured || !signedIn);

  if (signedIn) {
    clearGisRetry();
    $('userEmailDisplay').textContent = state.user.email || state.user.displayName || 'Signed In';
  } else if (configured && isSettingsOpen()) {
    requestAnimationFrame(() => renderGoogleButton());
  }
}

function updateSyncPill() {
  const pill = $('syncStatusPill');
  if (!isFirebaseConfigured()) {
    pill.textContent = 'Local Mode';
    pill.classList.remove('online');
  } else if (!state.fbReady) {
    pill.textContent = state.fbError ? 'Sync Offline' : 'Connecting…';
    pill.classList.remove('online');
  } else if (!state.user) {
    pill.textContent = 'Not Signed In';
    pill.classList.remove('online');
  } else if (!navigator.onLine) {
    pill.textContent = 'Offline Cache';
    pill.classList.remove('online');
  } else {
    pill.textContent = 'Cloud Synced';
    pill.classList.add('online');
  }
}

function stopCloudSync() {
  if (state.unsubSongs) {
    state.unsubSongs();
    state.unsubSongs = null;
  }
}

async function startCloudSync(uid) {
  stopCloudSync();
  const { collection, onSnapshot, doc, setDoc } = state.fb.fsMod;
  const colRef = collection(state.db, 'users', uid, 'songs');

  const prevOwner = getStoredOwnerUid();
  // Only upload pre-login local songs when this browser had no previous cloud owner
  const shouldUploadLocalDrafts = !prevOwner && state.songs.length > 0;
  const localDrafts = shouldUploadLocalDrafts ? [...state.songs] : [];

  if (prevOwner && prevOwner !== uid) {
    // Prevent leaking songs from a previous account into a different account
    state.songs = [];
    saveLocalSongs();
  }
  setStoredOwnerUid(uid);

  let firstSnap = true;
  state.unsubSongs = onSnapshot(colRef, async snap => {
    const cloudMap = new Map();
    snap.forEach(d => cloudMap.set(d.id, normalizeSong({ id: d.id, ...d.data() })));

    if (firstSnap) {
      firstSnap = false;
      for (const localSong of localDrafts) {
        if (!cloudMap.has(localSong.id)) {
          cloudMap.set(localSong.id, localSong);
          try {
            await setDoc(doc(state.db, 'users', uid, 'songs', localSong.id), localSong);
          } catch (e) {
            console.warn('Merge upload skipped:', e);
          }
        }
      }
    }

    state.songs = Array.from(cloudMap.values());
    saveLocalSongs();

    if (state.view === 'library') {
      renderLibrary();
    } else if (state.view === 'song' && !state.sharedSong && state.currentSongId) {
      const updated = getSongById(state.currentSongId);
      if (updated) renderSongView(updated, false);
    }
  }, err => {
    console.warn('Snapshot listener error:', err);
    setAuthStatus(`Sync error: ${err?.code || err?.message}`);
  });
}

async function persistSong(song) {
  const clean = normalizeSong({ ...song, updatedAt: Date.now() });
  const idx = state.songs.findIndex(s => s.id === clean.id);
  if (idx >= 0) state.songs[idx] = clean;
  else state.songs.unshift(clean);
  saveLocalSongs();

  if (state.fbReady && state.user) {
    try {
      const { doc, setDoc } = state.fb.fsMod;
      await setDoc(doc(state.db, 'users', state.user.uid, 'songs', clean.id), clean);
    } catch (e) {
      console.warn('Queued cloud save:', e);
    }
  }
  return clean;
}

async function removeSong(songId) {
  state.songs = state.songs.filter(s => s.id !== songId);
  saveLocalSongs();

  if (state.fbReady && state.user) {
    try {
      const { doc, deleteDoc } = state.fb.fsMod;
      await deleteDoc(doc(state.db, 'users', state.user.uid, 'songs', songId));
    } catch (e) {
      console.warn('Queued cloud delete:', e);
    }
  }
}

async function loadSharedSongFromUrl() {
  const params = new URLSearchParams(window.location.search);
  const uid = params.get('u');
  const songId = params.get('s');
  if (!uid || !songId) return false;

  if (!state.fbReady) {
    showToast('Cloud config required to open shared songs');
    return false;
  }

  try {
    const { doc, getDoc } = state.fb.fsMod;
    const snap = await getDoc(doc(state.db, 'users', uid, 'songs', songId));
    if (!snap.exists()) {
      showToast('Shared song not found or link disabled');
      return false;
    }
    const song = normalizeSong({ id: snap.id, ...snap.data() });
    if (!song.isPublic) {
      showToast('This share link is no longer public');
      return false;
    }
    state.sharedSong = song;
    openSong(song, true);
    return true;
  } catch (err) {
    console.warn('Shared song load error:', err);
    showToast('Unable to open shared song');
    return false;
  }
}

// ============================================================
// 6. VIEW NAVIGATION
// ============================================================
function setView(viewName) {
  if (state.view === 'song' && viewName !== 'song') {
    stopAutoScroll();
  }
  state.view = viewName;

  $('viewLibrary').classList.toggle('hidden', viewName !== 'library');
  $('viewSong').classList.toggle('hidden', viewName !== 'song');
  $('viewEditor').classList.toggle('hidden', viewName !== 'editor');

  const isShared = viewName === 'song' && Boolean(state.sharedSong);

  $('btnBack').classList.toggle('hidden', viewName === 'library');
  $('sharedBadge').classList.toggle('hidden', !isShared);
  $('btnAddSong').classList.toggle('hidden', viewName !== 'library');
  $('btnEditSong').classList.toggle('hidden', viewName !== 'song' || isShared);
  $('btnShareSong').classList.toggle('hidden', viewName !== 'song' || isShared);
  $('btnSaveSharedCopy').classList.toggle('hidden', !isShared);

  if (viewName === 'library') {
    $('headerTitle').textContent = 'Delights Chords';
    renderLibrary();
  } else if (viewName === 'editor') {
    $('headerTitle').textContent = state.editingSongId ? 'Edit Song' : 'New Song';
  }
  window.scrollTo(0, 0);
}

function getSongById(id) {
  return state.songs.find(s => s.id === id) || null;
}

// ============================================================
// 7. LIBRARY VIEW RENDERING
// ============================================================
function getFilteredSongs() {
  const q = state.search.trim().toLowerCase();
  let list = state.songs.filter(song => {
    if (state.onlyFav && !song.favorite) return false;
    if (state.selectedTag && !song.tags.includes(state.selectedTag)) return false;
    if (!q) return true;
    const hay = [
      song.title,
      song.artist,
      song.tags.join(' '),
      extractPlainLyrics(song.content)
    ].join(' ').toLowerCase();
    return hay.includes(q);
  });

  if (state.sortBy === 'title') {
    list.sort((a, b) => a.title.localeCompare(b.title));
  } else if (state.sortBy === 'artist') {
    list.sort((a, b) => (a.artist || 'zzz').localeCompare(b.artist || 'zzz') || a.title.localeCompare(b.title));
  } else {
    list.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  }

  return list;
}

function renderTagFilters() {
  const tagSet = new Set();
  for (const s of state.songs) {
    for (const t of s.tags) tagSet.add(t);
  }
  const tags = Array.from(tagSet).sort((a, b) => a.localeCompare(b));
  const row = $('tagFilterRow');

  if (!tags.length) {
    state.selectedTag = '';
    row.classList.add('hidden');
    row.innerHTML = '';
    return;
  }

  if (state.selectedTag && !tagSet.has(state.selectedTag)) {
    state.selectedTag = '';
  }

  row.classList.remove('hidden');
  row.innerHTML = [
    `<button class="chip-btn${!state.selectedTag ? ' active' : ''}" data-tag="">All</button>`,
    ...tags.map(t => `<button class="chip-btn${state.selectedTag === t ? ' active' : ''}" data-tag="${escapeHtml(t)}">${escapeHtml(t)}</button>`)
  ].join('');
}

function renderLibrary() {
  renderTagFilters();
  const filtered = getFilteredSongs();
  const listEl = $('songList');
  const emptyEl = $('emptyLibrary');
  const countEl = $('songCount');

  if (!state.songs.length) {
    listEl.innerHTML = '';
    countEl.textContent = '';
    emptyEl.classList.remove('hidden');
    return;
  }

  emptyEl.classList.add('hidden');
  countEl.textContent = `${filtered.length} of ${state.songs.length} song${state.songs.length === 1 ? '' : 's'}`;

  if (!filtered.length) {
    listEl.innerHTML = '<div class="empty-state"><p>No matching songs found.</p></div>';
    return;
  }

  listEl.innerHTML = filtered.map(song => {
    const effKey = transposeKey(song.key, song.transposeOffset || 0);
    const chips = [];
    if (effKey) chips.push(`<span class="meta-chip accent">Key ${escapeHtml(effKey)}</span>`);
    if (song.capo > 0) chips.push(`<span class="meta-chip">Capo ${song.capo}</span>`);
    if (song.bpm) chips.push(`<span class="meta-chip">${song.bpm} BPM</span>`);
    if (song.isPublic) chips.push('<span class="meta-chip shared">Shared</span>');
    for (const t of song.tags.slice(0, 3)) {
      chips.push(`<span class="meta-chip">${escapeHtml(t)}</span>`);
    }

    return `
      <div class="song-card" data-song-id="${escapeHtml(song.id)}">
        <div class="song-card-main">
          <div class="song-card-title">${escapeHtml(song.title)}</div>
          <div class="song-card-artist">${escapeHtml(song.artist || 'Unknown Artist')}</div>
          <div class="song-card-meta">${chips.join('')}</div>
        </div>
        <button class="song-card-fav${song.favorite ? ' is-fav' : ''}" data-fav-id="${escapeHtml(song.id)}" aria-label="Favorite">${song.favorite ? '★' : '☆'}</button>
      </div>
    `;
  }).join('');
}

// ============================================================
// 8. SONG PERFORMANCE VIEW
// ============================================================
function openSong(song, isShared = false) {
  state.sharedSong = isShared ? song : null;
  state.currentSongId = isShared ? null : song.id;
  state.viewTranspose = song.transposeOffset || 0;
  state.viewCapo = song.capo || 0;
  state.viewScrollSpeed = song.scrollSpeed || 30;
  state.showChordsBar = state.prefs.showChordsBar;

  setView('song');
  renderSongView(song, true);
}

function getActiveSong() {
  return state.sharedSong || getSongById(state.currentSongId);
}

function renderSongView(song, syncControls = true) {
  $('headerTitle').textContent = song.title;
  $('songTitleDisplay').textContent = song.title;
  $('songArtistDisplay').textContent = song.artist || '';
  $('songArtistDisplay').classList.toggle('hidden', !song.artist);

  const favBtn = $('btnToggleFav');
  favBtn.classList.toggle('hidden', Boolean(state.sharedSong));
  favBtn.classList.toggle('is-fav', song.favorite);
  favBtn.textContent = song.favorite ? '★' : '☆';

  const effKey = transposeKey(song.key, state.viewTranspose);
  const meta = [];
  if (effKey) meta.push(`<span class="meta-chip accent">Key ${escapeHtml(effKey)}</span>`);
  if (state.viewCapo > 0) meta.push(`<span class="meta-chip accent">Capo ${state.viewCapo}</span>`);
  if (song.bpm) meta.push(`<span class="meta-chip">${song.bpm} BPM</span>`);
  if (song.tuning && song.tuning !== 'Standard') meta.push(`<span class="meta-chip">${escapeHtml(song.tuning)}</span>`);
  if (song.strumming) meta.push(`<span class="meta-chip">${escapeHtml(song.strumming)}</span>`);
  for (const t of song.tags) meta.push(`<span class="meta-chip">${escapeHtml(t)}</span>`);
  $('songMetaRow').innerHTML = meta.join('');

  const notesEl = $('songNotesDisplay');
  notesEl.textContent = song.notes || '';
  notesEl.classList.toggle('hidden', !song.notes);

  if (syncControls) {
    $('capoSelect').value = String(state.viewCapo);
    $('scrollSpeedSlider').value = String(state.viewScrollSpeed);
    $('scrollSpeedVal').textContent = String(state.viewScrollSpeed);
  }

  $('transposeReadout').textContent = state.viewTranspose > 0 ? `+${state.viewTranspose}` : String(state.viewTranspose);
  $('btnToggleChordsBar').classList.toggle('active', state.showChordsBar);
  $('btnToggleCols').classList.toggle('active', state.twoCol);
  $('songBody').classList.toggle('two-col', state.twoCol);

  const preferFlat = shouldUseFlats(song.key, state.viewTranspose);
  const { html, chords } = renderSongHtml(song.content, state.viewTranspose, preferFlat);
  $('songBody').innerHTML = html || '<div class="comment-line">No lyrics or chords yet.</div>';

  renderChordsUsedStrip(chords);
  updateSaveViewPrefsButton(song);
}

function updateSaveViewPrefsButton(song) {
  if (state.sharedSong) {
    $('btnSaveViewPrefs').classList.add('hidden');
    return;
  }
  const dirty =
    state.viewTranspose !== (song.transposeOffset || 0) ||
    state.viewCapo !== (song.capo || 0) ||
    state.viewScrollSpeed !== (song.scrollSpeed || 30);
  $('btnSaveViewPrefs').classList.toggle('hidden', !dirty);
}

function renderChordsUsedStrip(chords) {
  const strip = $('chordsUsedStrip');
  if (!state.showChordsBar || !chords.length) {
    strip.classList.add('hidden');
    strip.innerHTML = '';
    return;
  }

  strip.classList.remove('hidden');
  strip.innerHTML = chords.map(name => {
    const { positions } = getChordPositions(name);
    const svg = positions.length
      ? renderChordSvg(positions[0], { compact: true })
      : renderUnknownChordSvg(name, { compact: true });
    return `
      <div class="chord-strip-card" data-chord="${escapeHtml(name)}">
        <div class="chord-strip-name">${escapeHtml(name)}</div>
        ${svg}
      </div>
    `;
  }).join('');
}

// ============================================================
// 9. CHORD DIAGRAM MODAL
// ============================================================
function openChordModal(chordName) {
  const info = getChordPositions(chordName);
  state.modalChordName = chordName;
  state.modalPositions = info.positions;
  state.modalVoicingIndex = 0;

  $('chordModalTitle').textContent = info.simplified ? `${chordName} (basic)` : chordName;
  renderChordModalVoicing();
  openModal('modalChord');
}

function renderChordModalVoicing() {
  const list = state.modalPositions;
  const box = $('chordSvgContainer');
  const counter = $('voicingCounter');

  if (!list.length) {
    box.innerHTML = renderUnknownChordSvg(state.modalChordName, { compact: false });
    counter.textContent = '0 / 0';
    $('btnVoicingPrev').disabled = true;
    $('btnVoicingNext').disabled = true;
    return;
  }

  const idx = ((state.modalVoicingIndex % list.length) + list.length) % list.length;
  state.modalVoicingIndex = idx;
  box.innerHTML = renderChordSvg(list[idx], { compact: false });
  counter.textContent = `${idx + 1} / ${list.length}`;
  $('btnVoicingPrev').disabled = list.length <= 1;
  $('btnVoicingNext').disabled = list.length <= 1;
}

// ============================================================
// 10. AUTO-SCROLL & WAKE LOCK
// ============================================================
async function requestWakeLock() {
  if (!('wakeLock' in navigator)) return;
  try {
    state.wakeLock = await navigator.wakeLock.request('screen');
    $('wakeLockBadge').classList.remove('hidden');
    state.wakeLock.addEventListener('release', () => {
      $('wakeLockBadge').classList.add('hidden');
    });
  } catch {}
}

async function releaseWakeLock() {
  if (!state.wakeLock) return;
  try {
    await state.wakeLock.release();
  } catch {}
  state.wakeLock = null;
  $('wakeLockBadge').classList.add('hidden');
}

function startScrollLoop() {
  state.scrolling = true;
  state.scrollLastTs = performance.now();
  state.scrollCarry = 0;
  updateScrollButton();
  requestWakeLock();

  const step = ts => {
    if (!state.scrolling) return;
    const dt = Math.min((ts - state.scrollLastTs) / 1000, 0.1);
    state.scrollLastTs = ts;

    const pxPerSec = 6 + Math.pow(state.viewScrollSpeed / 100, 1.45) * 129;
    state.scrollCarry += pxPerSec * dt;

    if (state.scrollCarry >= 1) {
      const move = Math.floor(state.scrollCarry);
      state.scrollCarry -= move;
      window.scrollBy(0, move);
    }

    const atBottom = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2;
    if (atBottom) {
      stopAutoScroll();
      showToast('Reached end of song');
      return;
    }

    state.scrollRaf = requestAnimationFrame(step);
  };

  state.scrollRaf = requestAnimationFrame(step);
}

function toggleAutoScroll() {
  if (state.scrolling || state.countdownTimer) {
    stopAutoScroll();
    return;
  }

  if (!state.prefs.countdown) {
    startScrollLoop();
    return;
  }

  let count = 3;
  const badge = $('scrollCountdown');
  badge.textContent = String(count);
  badge.classList.remove('hidden');
  updateScrollButton(true);

  state.countdownTimer = setInterval(() => {
    count--;
    if (count <= 0) {
      clearInterval(state.countdownTimer);
      state.countdownTimer = null;
      badge.classList.add('hidden');
      startScrollLoop();
    } else {
      badge.textContent = String(count);
    }
  }, 1000);
}

function stopAutoScroll() {
  if (state.countdownTimer) {
    clearInterval(state.countdownTimer);
    state.countdownTimer = null;
  }
  if (state.scrollRaf) {
    cancelAnimationFrame(state.scrollRaf);
    state.scrollRaf = null;
  }
  state.scrolling = false;
  $('scrollCountdown').classList.add('hidden');
  updateScrollButton(false);
  releaseWakeLock();
}

function updateScrollButton(counting = false) {
  const btn = $('btnScrollToggle');
  if (state.scrolling) {
    btn.textContent = '⏸ Pause';
    btn.classList.add('active');
  } else if (counting) {
    btn.textContent = '✕ Cancel';
    btn.classList.add('active');
  } else {
    btn.textContent = '▶ Scroll';
    btn.classList.remove('active');
  }
}

// ============================================================
// 11. SONG EDITOR
// ============================================================
function openEditor(song = null) {
  state.editingSongId = song ? song.id : null;

  $('edTitle').value = song ? song.title : '';
  $('edArtist').value = song ? song.artist : '';
  $('edKey').value = song ? song.key : 'G';
  $('edCapo').value = song ? song.capo : 0;
  $('edBpm').value = song && song.bpm ? song.bpm : '';
  $('edTuning').value = song ? song.tuning : 'Standard';
  $('edStrumming').value = song ? song.strumming : '';
  $('edTags').value = song ? song.tags.join(', ') : '';
  $('edNotes').value = song ? song.notes : '';
  $('edContent').value = song ? song.content : '';

  $('btnDeleteSong').classList.toggle('hidden', !song);
  $('edPreview').classList.add('hidden');
  $('edContent').classList.remove('hidden');
  $('btnTogglePreview').textContent = 'Preview';

  renderQuickChordChips();
  setView('editor');
}

function renderQuickChordChips() {
  const key = $('edKey').value || 'G';
  const chords = getChordsForKey(key);
  const extras = ['{Verse}', '{Chorus}', '{Bridge}'];

  $('quickChordChips').innerHTML = [
    ...chords.map(c => `<button type="button" class="quick-chip" data-insert="[${escapeHtml(c)}]">${escapeHtml(c)}</button>`),
    ...extras.map(x => `<button type="button" class="quick-chip" data-insert="${escapeHtml(x)}\n">${escapeHtml(x.replace(/[{}]/g, ''))}</button>`)
  ].join('');
}

function insertAtCursor(textarea, text) {
  const start = textarea.selectionStart ?? textarea.value.length;
  const end = textarea.selectionEnd ?? textarea.value.length;
  const before = textarea.value.slice(0, start);
  const after = textarea.value.slice(end);
  textarea.value = before + text + after;
  const nextPos = start + text.length;
  textarea.focus();
  textarea.setSelectionRange(nextPos, nextPos);
}

// ============================================================
// 12. SHARE MODAL
// ============================================================
function openShareModal() {
  const song = getActiveSong();
  if (!song || state.sharedSong) return;

  if (!state.fbReady || !state.user) {
    $('shareToggle').checked = false;
    $('shareToggle').disabled = true;
    $('shareLinkBox').classList.add('hidden');
    $('shareStatusHint').textContent = 'Sign in to Cloud Sync in Settings to generate a public read-only link for friends.';
    openModal('modalShare');
    return;
  }

  $('shareToggle').disabled = false;
  $('shareToggle').checked = Boolean(song.isPublic);
  $('shareStatusHint').textContent = 'Anyone with the link can view, transpose, and auto-scroll this song without logging in.';
  updateShareLinkUI(song);
  openModal('modalShare');
}

function updateShareLinkUI(song) {
  const box = $('shareLinkBox');
  if (!song.isPublic || !state.user) {
    box.classList.add('hidden');
    return;
  }
  const base = `${window.location.origin}${window.location.pathname}`;
  const url = `${base}?u=${encodeURIComponent(state.user.uid)}&s=${encodeURIComponent(song.id)}`;
  $('shareUrlInput').value = url;
  box.classList.remove('hidden');
  $('btnNativeShare').classList.toggle('hidden', !navigator.share);
}

// ============================================================
// 13. BACKUP & RESTORE
// ============================================================
function exportBackupJson() {
  const payload = {
    app: 'Delights Chords',
    version: APP_VERSION,
    exportedAt: new Date().toISOString(),
    songs: state.songs
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const dateStr = new Date().toISOString().slice(0, 10);
  a.href = url;
  a.download = `delights-chords-backup-${dateStr}.json`;
  a.click();
  URL.revokeObjectURL(url);
  showToast('Backup exported');
}

async function handleRestoreFile(file) {
  try {
    const text = await file.text();
    const parsed = JSON.parse(text);
    const incoming = Array.isArray(parsed) ? parsed : parsed.songs;
    if (!Array.isArray(incoming) || !incoming.length) {
      showToast('No songs found in backup file');
      return;
    }

    let count = 0;
    for (const item of incoming) {
      await persistSong(normalizeSong(item));
      count++;
    }
    renderLibrary();
    showToast(`Restored ${count} song${count === 1 ? '' : 's'}`);
    closeModal('modalSettings');
  } catch (err) {
    console.error('Restore error:', err);
    showToast('Invalid JSON backup file');
  }
}

// ============================================================
// 14. SAMPLE SONG & MODALS
// ============================================================
async function loadSampleSong() {
  const sample = normalizeSong({
    title: 'House of the Rising Sun',
    artist: 'Traditional Folk',
    key: 'Am',
    capo: 0,
    bpm: 78,
    tuning: 'Standard',
    strumming: '6/8 Arpeggio (B-3-2-1-2-3)',
    tags: ['Folk', 'Classic', 'Acoustic'],
    notes: 'Let the bass note ring cleanly on beat 1.',
    scrollSpeed: 28,
    content: `{Intro}
[Am] [C] [D] [F]
[Am] [E7] [Am] [E7]

{Verse 1}
There [Am]is a [C]house in [D]New Or[F]leans
They [Am]call the [C]Rising [E7]Sun
And it's [Am]been the [C]ruin of [D]many a poor [F]boy
And [Am]God, I [E7]know I'm [Am]one

{Verse 2}
My [Am]mother [C]was a [D]tai[F]lor
She [Am]sewed my [C]new blue [E7]jeans
My [Am]father [C]was a [D]gamblin' [F]man
[Am]Down in [E7]New Or[Am]leans

{Outro}
[Am] [C] [D] [F]
[Am] [E7] [Am]`
  });

  const saved = await persistSong(sample);
  showToast('Sample song added');
  openSong(saved, false);
}

function openModal(id) {
  $(id).classList.remove('hidden');
  if (id === 'modalSettings') {
    updateAuthUI();
  }
}

function closeModal(id) {
  $(id).classList.add('hidden');
  if (id === 'modalSettings') {
    clearGisRetry();
  }
}

// ============================================================
// 15. EVENT WIRING
// ============================================================
function bindEvents() {
  $('btnBack').addEventListener('click', () => {
    if (state.view === 'editor' && state.editingSongId) {
      const existing = getSongById(state.editingSongId);
      if (existing) {
        openSong(existing, false);
        return;
      }
    }
    if (state.sharedSong) {
      state.sharedSong = null;
      history.replaceState({}, '', window.location.pathname);
    }
    setView('library');
  });

  $('btnAddSong').addEventListener('click', () => openEditor(null));
  $('btnEmptyAdd').addEventListener('click', () => openEditor(null));
  $('btnLoadSample').addEventListener('click', loadSampleSong);

  $('btnEditSong').addEventListener('click', () => {
    const song = getActiveSong();
    if (song && !state.sharedSong) openEditor(song);
  });

  $('btnShareSong').addEventListener('click', openShareModal);

  $('btnSaveSharedCopy').addEventListener('click', async () => {
    if (!state.sharedSong) return;
    const copy = normalizeSong({
      ...state.sharedSong,
      id: generateId(),
      isPublic: false,
      favorite: false,
      updatedAt: Date.now()
    });
    const saved = await persistSong(copy);
    state.sharedSong = null;
    history.replaceState({}, '', window.location.pathname);
    showToast('Saved to your library');
    openSong(saved, false);
  });

  $('btnSettings').addEventListener('click', () => openModal('modalSettings'));

  // Library search & filters
  $('searchInput').addEventListener('input', e => {
    state.search = e.target.value;
    $('btnClearSearch').classList.toggle('hidden', !state.search);
    renderLibrary();
  });

  $('btnClearSearch').addEventListener('click', () => {
    state.search = '';
    $('searchInput').value = '';
    $('btnClearSearch').classList.add('hidden');
    renderLibrary();
  });

  $('btnFilterFav').addEventListener('click', e => {
    state.onlyFav = !state.onlyFav;
    e.currentTarget.classList.toggle('active', state.onlyFav);
    e.currentTarget.setAttribute('aria-pressed', String(state.onlyFav));
    renderLibrary();
  });

  $('sortSelect').addEventListener('change', e => {
    state.sortBy = e.target.value;
    renderLibrary();
  });

  $('tagFilterRow').addEventListener('click', e => {
    const btn = e.target.closest('[data-tag]');
    if (!btn) return;
    state.selectedTag = btn.dataset.tag;
    renderLibrary();
  });

  $('songList').addEventListener('click', async e => {
    const favBtn = e.target.closest('[data-fav-id]');
    if (favBtn) {
      e.stopPropagation();
      const song = getSongById(favBtn.dataset.favId);
      if (song) {
        await persistSong({ ...song, favorite: !song.favorite });
        renderLibrary();
      }
      return;
    }
    const card = e.target.closest('[data-song-id]');
    if (card) {
      const song = getSongById(card.dataset.songId);
      if (song) openSong(song, false);
    }
  });

  // Song performance controls
  $('btnToggleFav').addEventListener('click', async () => {
    const song = getActiveSong();
    if (!song || state.sharedSong) return;
    const saved = await persistSong({ ...song, favorite: !song.favorite });
    renderSongView(saved, false);
  });

  $('btnTransDown').addEventListener('click', () => {
    const song = getActiveSong();
    if (!song) return;
    state.viewTranspose = state.viewTranspose <= -11 ? 0 : state.viewTranspose - 1;
    renderSongView(song, false);
  });

  $('btnTransUp').addEventListener('click', () => {
    const song = getActiveSong();
    if (!song) return;
    state.viewTranspose = state.viewTranspose >= 11 ? 0 : state.viewTranspose + 1;
    renderSongView(song, false);
  });

  $('capoSelect').addEventListener('change', e => {
    const song = getActiveSong();
    if (!song) return;
    state.viewCapo = Number(e.target.value) || 0;
    renderSongView(song, false);
  });

  $('btnFontDown').addEventListener('click', () => {
    state.prefs.fontSize = Math.max(12, state.prefs.fontSize - 1);
    applyFontSize();
    savePrefs();
  });

  $('btnFontUp').addEventListener('click', () => {
    state.prefs.fontSize = Math.min(28, state.prefs.fontSize + 1);
    applyFontSize();
    savePrefs();
  });

  $('btnToggleChordsBar').addEventListener('click', () => {
    const song = getActiveSong();
    if (!song) return;
    state.showChordsBar = !state.showChordsBar;
    renderSongView(song, false);
  });

  $('btnToggleCols').addEventListener('click', () => {
    const song = getActiveSong();
    if (!song) return;
    state.twoCol = !state.twoCol;
    renderSongView(song, false);
  });

  $('btnSaveViewPrefs').addEventListener('click', async () => {
    const song = getActiveSong();
    if (!song || state.sharedSong) return;
    const saved = await persistSong({
      ...song,
      transposeOffset: state.viewTranspose,
      capo: state.viewCapo,
      scrollSpeed: state.viewScrollSpeed
    });
    renderSongView(saved, false);
    showToast('Saved key, capo & scroll speed');
  });

  const handleChordTap = e => {
    const target = e.target.closest('[data-chord]');
    if (!target) return;
    openChordModal(target.dataset.chord);
  };
  $('songBody').addEventListener('click', handleChordTap);
  $('chordsUsedStrip').addEventListener('click', handleChordTap);

  // Auto-scroll controls
  $('btnScrollToggle').addEventListener('click', toggleAutoScroll);

  $('scrollSpeedSlider').addEventListener('input', e => {
    state.viewScrollSpeed = Number(e.target.value) || 30;
    $('scrollSpeedVal').textContent = String(state.viewScrollSpeed);
    const song = getActiveSong();
    if (song) updateSaveViewPrefsButton(song);
  });

  $('btnScrollTop').addEventListener('click', () => {
    stopAutoScroll();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });

  // Chord modal controls
  $('btnCloseChordModal').addEventListener('click', () => closeModal('modalChord'));
  $('btnVoicingPrev').addEventListener('click', () => {
    state.modalVoicingIndex--;
    renderChordModalVoicing();
  });
  $('btnVoicingNext').addEventListener('click', () => {
    state.modalVoicingIndex++;
    renderChordModalVoicing();
  });

  // Editor controls
  $('edKey').addEventListener('change', renderQuickChordChips);

  $('quickChordChips').addEventListener('click', e => {
    const btn = e.target.closest('[data-insert]');
    if (!btn) return;
    insertAtCursor($('edContent'), btn.dataset.insert);
  });

  $('btnOpenPaste').addEventListener('click', () => {
    $('pasteRawInput').value = '';
    openModal('modalPaste');
  });

  $('btnClosePasteModal').addEventListener('click', () => closeModal('modalPaste'));
  $('btnCancelPaste').addEventListener('click', () => closeModal('modalPaste'));
  $('btnApplyPaste').addEventListener('click', () => {
    const converted = convertChordsOverLyrics($('pasteRawInput').value);
    const ed = $('edContent');
    ed.value = ed.value.trim() ? `${ed.value.trim()}\n\n${converted}` : converted;
    closeModal('modalPaste');
    showToast('Converted to ChordPro');
  });

  $('btnTogglePreview').addEventListener('click', () => {
    const previewEl = $('edPreview');
    const textEl = $('edContent');
    const showing = !previewEl.classList.contains('hidden');
    if (showing) {
      previewEl.classList.add('hidden');
      textEl.classList.remove('hidden');
      $('btnTogglePreview').textContent = 'Preview';
    } else {
      const { html } = renderSongHtml(textEl.value, 0, shouldUseFlats($('edKey').value, 0));
      previewEl.innerHTML = html || '<div class="comment-line">Nothing to preview yet.</div>';
      textEl.classList.add('hidden');
      previewEl.classList.remove('hidden');
      $('btnTogglePreview').textContent = 'Edit';
    }
  });

  $('btnCancelEdit').addEventListener('click', () => {
    if (state.editingSongId) {
      const existing = getSongById(state.editingSongId);
      if (existing) {
        openSong(existing, false);
        return;
      }
    }
    setView('library');
  });

  $('btnDeleteSong').addEventListener('click', async () => {
    if (!state.editingSongId) return;
    if (!confirm('Delete this song permanently?')) return;
    await removeSong(state.editingSongId);
    state.editingSongId = null;
    state.currentSongId = null;
    showToast('Song deleted');
    setView('library');
  });

  $('songForm').addEventListener('submit', async e => {
    e.preventDefault();
    const existing = state.editingSongId ? getSongById(state.editingSongId) : null;
    const tags = $('edTags').value
      .split(',')
      .map(t => t.trim())
      .filter(Boolean);

    const payload = normalizeSong({
      ...(existing || {}),
      id: existing ? existing.id : generateId(),
      title: $('edTitle').value.trim(),
      artist: $('edArtist').value.trim(),
      key: $('edKey').value,
      capo: Number($('edCapo').value) || 0,
      bpm: $('edBpm').value ? Number($('edBpm').value) : null,
      tuning: $('edTuning').value.trim() || 'Standard',
      strumming: $('edStrumming').value.trim(),
      tags,
      notes: $('edNotes').value.trim(),
      content: $('edContent').value
    });

    const saved = await persistSong(payload);
    showToast(existing ? 'Song updated' : 'Song added');
    openSong(saved, false);
  });

  // Share modal controls
  $('btnCloseShareModal').addEventListener('click', () => closeModal('modalShare'));

  $('shareToggle').addEventListener('change', async e => {
    const song = getActiveSong();
    if (!song || state.sharedSong) return;
    const saved = await persistSong({ ...song, isPublic: e.target.checked });
    updateShareLinkUI(saved);
    showToast(saved.isPublic ? 'Public link enabled' : 'Public link disabled');
  });

  $('btnCopyShare').addEventListener('click', async () => {
    const url = $('shareUrlInput').value;
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      showToast('Share link copied');
    } catch {
      $('shareUrlInput').select();
      document.execCommand('copy');
      showToast('Share link copied');
    }
  });

  $('btnNativeShare').addEventListener('click', async () => {
    const song = getActiveSong();
    const url = $('shareUrlInput').value;
    if (!navigator.share || !song || !url) return;
    try {
      await navigator.share({ title: `${song.title} — Delights Chords`, url });
    } catch {}
  });

  // Settings & Auth controls
  $('btnCloseSettings').addEventListener('click', () => closeModal('modalSettings'));

  $('btnEmailSignIn').addEventListener('click', async () => {
    if (!state.fbReady) {
      setAuthStatus('Firebase is not connected yet. Check your internet connection.');
      return;
    }
    const email = $('authEmail').value.trim();
    const password = $('authPassword').value;
    if (!email || password.length < 6) {
      setAuthStatus('Enter a valid email and password (at least 6 characters).');
      return;
    }
    try {
      setAuthStatus('');
      await state.fb.authMod.signInWithEmailAndPassword(state.auth, email, password);
      showToast('Signed in');
      closeModal('modalSettings');
    } catch (err) {
      setAuthStatus(`Sign in failed: ${err.code || err.message}`);
    }
  });

  $('btnEmailSignUp').addEventListener('click', async () => {
    if (!state.fbReady) {
      setAuthStatus('Firebase is not connected yet. Check your internet connection.');
      return;
    }
    const email = $('authEmail').value.trim();
    const password = $('authPassword').value;
    if (!email || password.length < 6) {
      setAuthStatus('Enter a valid email and password (at least 6 characters).');
      return;
    }
    try {
      setAuthStatus('');
      await state.fb.authMod.createUserWithEmailAndPassword(state.auth, email, password);
      showToast('Account created');
      closeModal('modalSettings');
    } catch (err) {
      setAuthStatus(`Sign up failed: ${err.code || err.message}`);
    }
  });

  $('btnSignOut').addEventListener('click', async () => {
    if (!state.fbReady) return;
    window.google?.accounts?.id?.disableAutoSelect?.();
    await state.fb.authMod.signOut(state.auth);
    showToast('Signed out');
  });

  $('prefShowChordsBar').addEventListener('change', e => {
    state.prefs.showChordsBar = e.target.checked;
    savePrefs();
  });

  $('prefCountdown').addEventListener('change', e => {
    state.prefs.countdown = e.target.checked;
    savePrefs();
  });

  $('btnExportJson').addEventListener('click', exportBackupJson);
  $('btnRestoreJson').addEventListener('click', () => $('restoreFileInput').click());
  $('restoreFileInput').addEventListener('change', e => {
    const file = e.target.files?.[0];
    if (file) handleRestoreFile(file);
    e.target.value = '';
  });

  for (const id of ['modalChord', 'modalPaste', 'modalShare', 'modalSettings']) {
    $(id).addEventListener('click', e => {
      if (e.target === e.currentTarget) closeModal(id);
    });
  }

  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      for (const id of ['modalChord', 'modalPaste', 'modalShare', 'modalSettings']) {
        closeModal(id);
      }
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && state.scrolling) {
      requestWakeLock();
    }
  });

  window.addEventListener('online', updateSyncPill);
  window.addEventListener('offline', updateSyncPill);
}

// ============================================================
// 16. SERVICE WORKER & BOOTSTRAP
// ============================================================
function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  navigator.serviceWorker.register('./sw.js').then(reg => {
    reg.addEventListener('updatefound', () => {
      const worker = reg.installing;
      if (!worker) return;
      worker.addEventListener('statechange', () => {
        if (worker.state === 'installed' && navigator.serviceWorker.controller) {
          showToast('App updated — reload for latest version');
        }
      });
    });
  }).catch(err => console.warn('SW registration skipped:', err));
}

async function init() {
  $('appVersionText').textContent = APP_VERSION;
  loadLocalData();
  bindEvents();
  registerServiceWorker();

  // Render local library immediately without waiting on network
  setView('library');

  // Load chord DB in background and refresh open song view once ready
  loadChordDatabase().then(loaded => {
    if (loaded && state.view === 'song') {
      const active = getActiveSong();
      if (active) renderSongView(active, false);
    }
  });

  await initFirebase();
  await loadSharedSongFromUrl();
}

init();