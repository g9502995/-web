// === STATE & CONFIG ===
let userConfig = {
  userId: "",
  homeCoords: [24.659710035666908, 121.82424418663483],
  alertCoords: [24.659710035666908, 121.82424418663483],
  alertRadius: 200,
  alertAfterTime: "00:00",
  streetFilter: "",
  isLinked: false
};

// === DOM ELEMENTS ===
const mapEl = document.getElementById('map');
const statusDot = document.getElementById('statusDot');
const statusText = document.getElementById('statusText');

const gpsBtn = document.getElementById('gpsBtn');
const centerAlertBtn = document.getElementById('centerAlertBtn');
const mapStyleBtn = document.getElementById('mapStyleBtn');
const settingsBtn = document.getElementById('settingsBtn');
const settingsModal = document.getElementById('settingsModal');
const closeSettingsBtn = document.getElementById('closeSettingsBtn');

const alertLatInput = document.getElementById('alertLat');
const alertLngInput = document.getElementById('alertLng');
const homeLatInput = document.getElementById('homeLat');
const homeLngInput = document.getElementById('homeLng');
const setAlertHereBtn = document.getElementById('setAlertHereBtn');
const setHomeHereBtn = document.getElementById('setHomeHereBtn');
const alertAddressInput = document.getElementById('alertAddressInput');
const homeAddressInput = document.getElementById('homeAddressInput');
const searchAlertAddressBtn = document.getElementById('searchAlertAddressBtn');
const searchHomeAddressBtn = document.getElementById('searchHomeAddressBtn');
const alertCoordInput = document.getElementById('alertCoordInput');
const homeCoordInput = document.getElementById('homeCoordInput');
const applyAlertCoordBtn = document.getElementById('applyAlertCoordBtn');
const applyHomeCoordBtn = document.getElementById('applyHomeCoordBtn');
const alertRadiusInput = document.getElementById('alertRadius');
const alertRadiusSlider = document.getElementById('alertRadiusSlider');
const alertRadiusVal = document.getElementById('alertRadiusVal');
const alertAfterTimeInput = document.getElementById('alertAfterTime');
const streetFilterInput = document.getElementById('streetFilter');
const myUserIdInput = document.getElementById('myUserIdInput');

const testLineMapBtn = document.getElementById('testLineMapBtn');
const testEtaBtn = document.getElementById('testEtaBtn');
const alertList = document.getElementById('alertList');

const truckCarousel = document.getElementById('truckCarousel');

// === GLOBALS ===
let map;
let currentTileLayer;
let currentMapStyle = localStorage.getItem('mapStyle') || 'dark';
let selectedPlate = null;
let lastTruckCount = 0;
let alertMarker;   // the point trucks are measured against (what used to be misleadingly called homeMarker)
let homeMarker;    // reference-only marker for where you actually live, separate from the alert point
let alertCircle;
let truckMarkers = {};
let truckHistory = {}; // { plate: [{ distance, time }, ...] } — rolling window, oldest first, mirrors server.js
const FETCH_INTERVAL = 10000;

const MAP_STYLES = {
  dark: {
    label: '深色雷達',
    url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
    maxZoom: 19,
    darkClass: true
  },
  light: {
    label: '標準街道',
    url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
    maxZoom: 19,
    darkClass: false
  },
  satellite: {
    label: '衛星影像',
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    attribution: '&copy; Esri',
    maxZoom: 19,
    darkClass: false
  }
};
const MAP_STYLE_ORDER = ['dark', 'light', 'satellite'];

// Same 5-layer precision approach logic as server.js — kept in sync so the UI badges
// match what actually triggers the LINE alert server-side.
const TREND_WINDOW = 3;
const STALE_DATA_MAX_AGE_MS = 2 * 60 * 1000;
const MIN_COLLECT_SPEED_KMH = 2;
const MAX_COLLECT_SPEED_KMH = 25;
const MAX_PLAUSIBLE_STEP_MPS = 25;
const MIN_NET_MOVE_M = 15;
const MIN_APPROACH_DROP_M = 15;
const MIN_LEAVE_RISE_M = 15;
const MAX_MOVE_ANGLE_DEG = 60;
const MAX_DIRECT_ANGLE_DEG = 75;
const DUAL_POINT_MIN_SEP_M = 30;

function getBearing(lat1, lon1, lat2, lon2) {
  const phi1 = lat1 * Math.PI / 180;
  const phi2 = lat2 * Math.PI / 180;
  const deltaLambda = (lon2 - lon1) * Math.PI / 180;
  const y = Math.sin(deltaLambda) * Math.cos(phi2);
  const x = Math.cos(phi1) * Math.sin(phi2) -
            Math.sin(phi1) * Math.cos(phi2) * Math.cos(deltaLambda);
  return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
}

function angleDiffDeg(a, b) {
  return Math.abs((a - b + 540) % 360 - 180);
}

function parseTaiwanTime(dtimeStr) {
  if (!dtimeStr || typeof dtimeStr !== 'string') return NaN;
  const m = dtimeStr.trim().match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})$/);
  if (!m) return NaN;
  return Date.parse(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}+08:00`);
}

function updateTruckTrend(history, key, sample) {
  const {
    lat, lng, distance, homeDistance, heading,
    gpsTimeMs, nowMs,
    alertLat, alertLng, homeLat, homeLng,
    alertRadius = 200
  } = sample;

  const empty = (reason, extra = {}) => ({
    isApproaching: false,
    isLeaving: false,
    isStale: false,
    isTooFast: false,
    speedKmh: 0,
    etaMsg: '',
    reason,
    ...extra
  });

  const effectiveTimeMs = Number.isFinite(gpsTimeMs) ? gpsTimeMs : nowMs;
  if (Number.isFinite(gpsTimeMs) && (nowMs - gpsTimeMs) > STALE_DATA_MAX_AGE_MS) {
    return empty('stale', { isStale: true, etaMsg: '訊號已過期' });
  }

  if (!history[key]) history[key] = [];
  const samples = history[key];

  const prev = samples.length > 0 ? samples[samples.length - 1] : null;
  if (!prev || effectiveTimeMs > prev.gpsTimeMs) {
    if (prev) {
      const dt = (effectiveTimeMs - prev.gpsTimeMs) / 1000;
      const stepMoveM = getDistance(prev.lat, prev.lng, lat, lng);
      if (dt > 0 && (stepMoveM / dt) > MAX_PLAUSIBLE_STEP_MPS) {
        history[key] = [{ lat, lng, distance, homeDistance, heading, gpsTimeMs: effectiveTimeMs }];
        return empty('gps_glitch');
      }
    }
    samples.push({ lat, lng, distance, homeDistance, heading, gpsTimeMs: effectiveTimeMs });
    if (samples.length > TREND_WINDOW) samples.shift();
  }

  if (samples.length < TREND_WINDOW) return empty('warming_up');

  const oldest = samples[0];
  const newest = samples[samples.length - 1];
  const prevSample = samples[samples.length - 2];
  const timeDiffSec = (newest.gpsTimeMs - oldest.gpsTimeMs) / 1000;
  if (timeDiffSec <= 0) return empty('no_time_diff');

  const distDiff = oldest.distance - newest.distance;
  const netMoveM = getDistance(oldest.lat, oldest.lng, newest.lat, newest.lng);
  const speedKmh = (netMoveM / timeDiffSec) * 3.6;

  if (distDiff <= -MIN_LEAVE_RISE_M) {
    return empty('leaving', { isLeaving: true, speedKmh, etaMsg: '正在駛離' });
  }
  if (netMoveM < MIN_NET_MOVE_M || speedKmh < MIN_COLLECT_SPEED_KMH) {
    return empty('idle_or_jitter', { speedKmh, etaMsg: '緩慢移動 / 停等中' });
  }
  if (speedKmh > MAX_COLLECT_SPEED_KMH) {
    return empty('too_fast', { isTooFast: true, speedKmh, etaMsg: `快速路過 (${speedKmh.toFixed(0)} km/h)` });
  }
  if (distDiff < MIN_APPROACH_DROP_M || (prevSample.distance - newest.distance) < -5) {
    return empty('not_converging', { speedKmh, etaMsg: `行駛中 (${speedKmh.toFixed(0)} km/h)` });
  }

  const moveBearing = getBearing(oldest.lat, oldest.lng, newest.lat, newest.lng);
  const bearingToAlert = getBearing(newest.lat, newest.lng, alertLat, alertLng);
  const moveAngleDiff = angleDiffDeg(moveBearing, bearingToAlert);
  const hasDirect = Number.isFinite(newest.heading) && newest.heading >= 0 && newest.heading <= 360;
  const directAngleDiff = hasDirect ? angleDiffDeg(newest.heading, bearingToAlert) : moveAngleDiff;

  if (moveAngleDiff > MAX_MOVE_ANGLE_DEG || directAngleDiff > MAX_DIRECT_ANGLE_DEG) {
    return empty('wrong_heading', { speedKmh, etaMsg: `非朝向此處 (${speedKmh.toFixed(0)} km/h)` });
  }

  const cpaDistance = newest.distance * Math.sin(moveAngleDiff * Math.PI / 180);
  const maxCpa = Math.max(alertRadius * 0.6, 80);
  if (cpaDistance > maxCpa) {
    return empty('parallel_road', { speedKmh, etaMsg: `鄰近道路經過 (${speedKmh.toFixed(0)} km/h)` });
  }

  if (Number.isFinite(homeLat) && Number.isFinite(homeLng)) {
    const alertHomeSep = getDistance(alertLat, alertLng, homeLat, homeLng);
    if (alertHomeSep > DUAL_POINT_MIN_SEP_M && Number.isFinite(oldest.homeDistance) && Number.isFinite(newest.homeDistance)) {
      const homeDistDiff = oldest.homeDistance - newest.homeDistance;
      const bearingToHome = getBearing(newest.lat, newest.lng, homeLat, homeLng);
      const homeAngleDiff = angleDiffDeg(moveBearing, bearingToHome);
      if (homeDistDiff < 10 || homeAngleDiff > 70) {
        return empty('not_heading_home', { speedKmh, etaMsg: `非開往住家 (${speedKmh.toFixed(0)} km/h)` });
      }
    }
  }

  const radialSpeedMps = Math.max(distDiff / timeDiffSec, 0.5);
  const etaMin = Math.max(1, Math.ceil((newest.distance / radialSpeedMps) / 60));
  return {
    isApproaching: true,
    isLeaving: false,
    isStale: false,
    isTooFast: false,
    speedKmh,
    etaMsg: `預計 ${etaMin} 分鐘抵達 (${speedKmh.toFixed(0)} km/h)`,
    reason: 'approaching'
  };
}

// === INIT ===
document.addEventListener('DOMContentLoaded', () => {
  loadSavedSettings();
  initMap();
  setupEventListeners();
  fetchTruckData();
  setInterval(fetchTruckData, FETCH_INTERVAL);
});

// === SETTINGS & MODAL ===
function loadSavedSettings() {
  const urlParams = new URLSearchParams(window.location.search);
  const urlUid = urlParams.get('uid');

  if (urlUid) {
    userConfig.userId = urlUid;
    localStorage.setItem('myUserId', urlUid);
    myUserIdInput.value = urlUid;
    window.history.replaceState({}, document.title, window.location.pathname);
    setTimeout(() => bindToLineBot(urlUid), 500);
  } else {
    const savedUserId = localStorage.getItem('myUserId');
    if (savedUserId) {
      userConfig.userId = savedUserId;
      myUserIdInput.value = savedUserId;
    }
  }

  const savedAlertLat = localStorage.getItem('alertLat');
  const savedAlertLng = localStorage.getItem('alertLng');
  const savedHomeLat = localStorage.getItem('homeLat');
  const savedHomeLng = localStorage.getItem('homeLng');
  const savedRadius = localStorage.getItem('alertRadius');
  const savedAfterTime = localStorage.getItem('alertAfterTime');
  const savedStreet = localStorage.getItem('streetFilter');

  if (savedAlertLat && savedAlertLng) {
    userConfig.alertCoords = [parseFloat(savedAlertLat), parseFloat(savedAlertLng)];
  }
  alertLatInput.value = userConfig.alertCoords[0];
  alertLngInput.value = userConfig.alertCoords[1];

  if (savedHomeLat && savedHomeLng) {
    userConfig.homeCoords = [parseFloat(savedHomeLat), parseFloat(savedHomeLng)];
  } else {
    // No home set yet — default it to the alert point so the marker has somewhere sane to sit
    // until the user explicitly sets a home location.
    userConfig.homeCoords = [...userConfig.alertCoords];
  }
  homeLatInput.value = userConfig.homeCoords[0];
  homeLngInput.value = userConfig.homeCoords[1];
  if (savedRadius) {
    userConfig.alertRadius = parseInt(savedRadius, 10);
    alertRadiusInput.value = savedRadius;
    alertRadiusSlider.value = savedRadius;
    alertRadiusVal.textContent = savedRadius;
  }
  if (savedAfterTime) {
    userConfig.alertAfterTime = savedAfterTime;
    alertAfterTimeInput.value = savedAfterTime;
  }
  if (savedStreet !== null && savedStreet !== undefined) {
    userConfig.streetFilter = savedStreet;
    streetFilterInput.value = savedStreet;
  }
}

function saveUserSettings() {
  userConfig.alertCoords = [parseFloat(alertLatInput.value), parseFloat(alertLngInput.value)];
  userConfig.homeCoords = [parseFloat(homeLatInput.value), parseFloat(homeLngInput.value)];
  userConfig.alertRadius = parseInt(alertRadiusInput.value, 10);
  userConfig.alertAfterTime = alertAfterTimeInput.value;
  userConfig.streetFilter = streetFilterInput.value.trim();

  localStorage.setItem('alertLat', userConfig.alertCoords[0]);
  localStorage.setItem('alertLng', userConfig.alertCoords[1]);
  localStorage.setItem('homeLat', userConfig.homeCoords[0]);
  localStorage.setItem('homeLng', userConfig.homeCoords[1]);
  localStorage.setItem('alertRadius', userConfig.alertRadius);
  localStorage.setItem('alertAfterTime', userConfig.alertAfterTime);
  localStorage.setItem('streetFilter', userConfig.streetFilter);

  updateMapCircle();
  bindToLineBot(); // update backend config silently
  vibrate(20);
}

function setupEventListeners() {
  settingsBtn.addEventListener('click', () => {
    settingsModal.classList.add('show');
    vibrate(30);
  });
  
  closeSettingsBtn.addEventListener('click', () => {
    settingsModal.classList.remove('show');
    vibrate(30);
  });

  settingsModal.addEventListener('click', (e) => {
    if (e.target === settingsModal) {
      settingsModal.classList.remove('show');
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && settingsModal.classList.contains('show')) {
      settingsModal.classList.remove('show');
    }
  });

  gpsBtn.addEventListener('click', () => locateMe('alert'));
  centerAlertBtn.addEventListener('click', () => {
    vibrate(20);
    selectedPlate = null;
    map.flyTo(userConfig.alertCoords, 16, { duration: 0.6 });
  });
  mapStyleBtn.addEventListener('click', () => {
    vibrate(20);
    cycleMapStyle();
  });
  setAlertHereBtn.addEventListener('click', () => locateMe('alert'));
  setHomeHereBtn.addEventListener('click', () => locateMe('home'));

  searchAlertAddressBtn.addEventListener('click', () => searchAddress('alert'));
  searchHomeAddressBtn.addEventListener('click', () => searchAddress('home'));
  alertAddressInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); searchAddress('alert'); } });
  homeAddressInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); searchAddress('home'); } });

  applyAlertCoordBtn.addEventListener('click', () => applyCoordInput('alert'));
  applyHomeCoordBtn.addEventListener('click', () => applyCoordInput('home'));
  alertCoordInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); applyCoordInput('alert'); } });
  homeCoordInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); applyCoordInput('home'); } });

  alertRadiusSlider.addEventListener('input', (e) => {
    alertRadiusVal.textContent = e.target.value;
    alertRadiusInput.value = e.target.value;
    if (alertCircle) alertCircle.setRadius(parseInt(e.target.value, 10));
  });

  alertRadiusSlider.addEventListener('change', saveUserSettings);
  alertAfterTimeInput.addEventListener('change', saveUserSettings);
  streetFilterInput.addEventListener('change', saveUserSettings);

  testLineMapBtn.addEventListener('click', () => { vibrate(50); testLineMapAlert(); });
  testEtaBtn.addEventListener('click', () => { vibrate(50); testEtaSimulation(); });
}

// === HAPTICS ===
function vibrate(pattern) {
  if ('vibrate' in navigator) navigator.vibrate(pattern);
}

// === GPS LOCATE ===
// target: 'alert' sets the point trucks are measured against, 'home' just sets the
// reference marker for where you actually live — they're independent on purpose.
function locateMe(target = 'alert') {
  vibrate(50);
  if (!navigator.geolocation) { alert('您的裝置不支援 GPS 定位'); return; }

  const originalHtml = gpsBtn.innerHTML;
  gpsBtn.innerHTML = '<div class="radar-spinner" style="width:20px;height:20px;margin:0;border-width:2px;"></div>';

  navigator.geolocation.getCurrentPosition(
    (pos) => {
      const lat = pos.coords.latitude, lng = pos.coords.longitude;
      if (target === 'home') {
        homeLatInput.value = lat.toFixed(7);
        homeLngInput.value = lng.toFixed(7);
        addLog(`🏠 住家位置已更新！`);
      } else {
        alertLatInput.value = lat.toFixed(7);
        alertLngInput.value = lng.toFixed(7);
        addLog(`📍 警報點已更新！`);
      }
      saveUserSettings();
      map.setView([lat, lng], 16);
      gpsBtn.innerHTML = originalHtml;
      vibrate([100, 50, 100]);
    },
    (err) => {
      console.error(err);
      alert('無法取得您的位置，請確認是否開啟定位權限。');
      gpsBtn.innerHTML = originalHtml;
      vibrate([300]);
    },
    { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }
  );
}

// === ADDRESS SEARCH (geocoding) ===
// target: 'alert' sets the point trucks are measured against, 'home' just sets the
// reference marker for where you actually live.
async function searchAddress(target = 'alert') {
  const input = target === 'home' ? homeAddressInput : alertAddressInput;
  const btn = target === 'home' ? searchHomeAddressBtn : searchAlertAddressBtn;
  const query = input.value.trim();
  if (!query) return;

  vibrate(30);
  const originalText = btn.textContent;
  btn.textContent = '搜尋中...';
  btn.disabled = true;

  try {
    const res = await fetch(`/api/geocode?q=${encodeURIComponent(query)}`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || '查詢失敗');

    const approxNote = data.approximate ? '（只找到路名，門牌號碼沒精準匹配，可拖曳地圖上的標記微調）' : '';
    if (target === 'home') {
      homeLatInput.value = data.lat.toFixed(7);
      homeLngInput.value = data.lng.toFixed(7);
      addLog(`🏠 住家位置已設定為：${data.displayName}${approxNote}`);
    } else {
      alertLatInput.value = data.lat.toFixed(7);
      alertLngInput.value = data.lng.toFixed(7);
      addLog(`📍 警報點已設定為：${data.displayName}${approxNote}`);
    }
    saveUserSettings();
    map.setView([data.lat, data.lng], 16);
    vibrate([100, 50, 100]);
  } catch (err) {
    alert('地址查詢失敗：' + err.message);
    vibrate([300]);
  } finally {
    btn.textContent = originalText;
    btn.disabled = false;
  }
}

// === MANUAL COORDINATE INPUT ===
// For pasting coordinates copied straight out of Google Maps (right-click a spot ->
// the "lat, lng" numbers at the top of the context menu), no geocoding involved at all.
function applyCoordInput(target = 'alert') {
  const input = target === 'home' ? homeCoordInput : alertCoordInput;
  const raw = input.value.trim();
  if (!raw) return;

  const parts = raw.split(',').map(s => s.trim()).filter(Boolean);
  if (parts.length !== 2) {
    alert('格式錯誤，請貼上「緯度, 經度」，例如：24.7841892, 121.7610684');
    return;
  }

  const lat = parseFloat(parts[0]);
  const lng = parseFloat(parts[1]);
  if (isNaN(lat) || isNaN(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    alert('座標數值不對，請確認格式是「緯度, 經度」');
    return;
  }

  vibrate(30);
  if (target === 'home') {
    homeLatInput.value = lat.toFixed(7);
    homeLngInput.value = lng.toFixed(7);
    addLog(`🏠 住家位置已設定為座標：${lat}, ${lng}`);
  } else {
    alertLatInput.value = lat.toFixed(7);
    alertLngInput.value = lng.toFixed(7);
    addLog(`📍 警報點已設定為座標：${lat}, ${lng}`);
  }
  saveUserSettings();
  map.setView([lat, lng], 16);
  vibrate([100, 50, 100]);
}

// === MAP SETUP ===
function applyMapStyle(styleKey, showNotice = false) {
  const key = MAP_STYLES[styleKey] ? styleKey : 'dark';
  const cfg = MAP_STYLES[key];
  currentMapStyle = key;
  localStorage.setItem('mapStyle', key);

  if (currentTileLayer) {
    map.removeLayer(currentTileLayer);
  }
  currentTileLayer = L.tileLayer(cfg.url, {
    maxZoom: cfg.maxZoom,
    attribution: cfg.attribution
  }).addTo(map);

  mapEl.classList.toggle('map-dark', !!cfg.darkClass);
  if (showNotice) showMapToast(`地圖樣式：${cfg.label}`);
}

function cycleMapStyle() {
  const idx = MAP_STYLE_ORDER.indexOf(currentMapStyle);
  const next = MAP_STYLE_ORDER[(idx + 1) % MAP_STYLE_ORDER.length];
  applyMapStyle(next, true);
}

let toastTimer = null;
function showMapToast(text) {
  let toast = document.getElementById('mapStyleToast');
  if (!toast) {
    toast = document.createElement('div');
    toast.id = 'mapStyleToast';
    toast.className = 'map-style-toast';
    document.body.appendChild(toast);
  }
  toast.textContent = text;
  toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('show'), 1800);
}

function initMap() {
  map = L.map('map', { zoomControl: false }).setView(userConfig.alertCoords, 15);

  // OpenStreetMap (with CSS dark radar filter) / Standard / Esri Satellite — no API key required
  applyMapStyle(currentMapStyle, false);

  const alertIcon = L.divIcon({
    className: 'custom-div-icon',
    html: '<div style="background-color: #3b82f6; width: 14px; height: 14px; border-radius: 50%; border: 2px solid #fff; box-shadow: 0 0 15px rgba(59,130,246,0.9);"></div>',
    iconSize: [14, 14],
    iconAnchor: [7, 7]
  });

  const homeIcon = L.divIcon({
    className: 'custom-div-icon',
    html: '<div style="font-size: 18px; filter: drop-shadow(0 0 6px rgba(255,255,255,0.6));">🏠</div>',
    iconSize: [22, 22],
    iconAnchor: [11, 11]
  });

  alertMarker = L.marker(userConfig.alertCoords, { icon: alertIcon, draggable: true }).addTo(map);
  alertMarker.bindTooltip('警報點（垃圾車靠近這裡才會通知）', { permanent: false, direction: 'top' });

  homeMarker = L.marker(userConfig.homeCoords, { icon: homeIcon, draggable: true }).addTo(map);
  homeMarker.bindTooltip('住家位置（僅供參考標示）', { permanent: false, direction: 'top' });

  alertCircle = L.circle(userConfig.alertCoords, {
    radius: userConfig.alertRadius,
    color: '#3b82f6',
    fillColor: '#3b82f6',
    fillOpacity: 0.12,
    weight: 1.5,
    dashArray: '6, 6'
  }).addTo(map);

  alertMarker.on('dragend', function (e) {
    const latlng = e.target.getLatLng();
    alertLatInput.value = latlng.lat.toFixed(7);
    alertLngInput.value = latlng.lng.toFixed(7);
    saveUserSettings();
  });

  homeMarker.on('dragend', function (e) {
    const latlng = e.target.getLatLng();
    homeLatInput.value = latlng.lat.toFixed(7);
    homeLngInput.value = latlng.lng.toFixed(7);
    saveUserSettings();
  });
}

function updateMapCircle() {
  if (alertMarker && alertCircle) {
    const lat = parseFloat(alertLatInput.value);
    const lng = parseFloat(alertLngInput.value);
    const r = parseInt(alertRadiusInput.value, 10);
    alertMarker.setLatLng([lat, lng]);
    alertCircle.setLatLng([lat, lng]);
    alertCircle.setRadius(r);
  }
  if (homeMarker) {
    const hLat = parseFloat(homeLatInput.value);
    const hLng = parseFloat(homeLngInput.value);
    if (!isNaN(hLat) && !isNaN(hLng)) homeMarker.setLatLng([hLat, hLng]);
  }
}

// === DATA FETCHING & CAROUSEL ===
async function fetchTruckData() {
  try {
    const res = await fetch('/api/garbage-trucks');
    if (!res.ok) throw new Error('API request failed');
    const data = await res.json();
    const trucks = data.result || [];
    updateTrucks(trucks);
    setStatus('active');
  } catch (error) {
    console.error('Fetch error:', error);
    setStatus('error');
  }
}

function formatDistance(meters) {
  if (meters >= 1000) return `${(meters / 1000).toFixed(2)} km`;
  return `${Math.round(meters)}m`;
}

function focusTruck(plate, lat, lng) {
  selectedPlate = plate;
  vibrate(15);
  map.flyTo([lat, lng], 16, { duration: 0.6 });
  if (truckMarkers[plate]) {
    truckMarkers[plate].openTooltip();
  }
  document.querySelectorAll('.truck-card[data-plate]').forEach(el => {
    el.classList.toggle('selected', el.dataset.plate === plate);
  });
}

function updateTrucks(data) {
  const nowMs = Date.now();
  const validTrucks = (data || [])
    .map(truck => {
      const lat = parseFloat(truck.Log_GISY);
      const lng = parseFloat(truck.Log_GISX);
      if (isNaN(lat) || isNaN(lng)) return null;
      const distance = getDistance(userConfig.alertCoords[0], userConfig.alertCoords[1], lat, lng);
      const homeDistance = getDistance(userConfig.homeCoords[0], userConfig.homeCoords[1], lat, lng);
      const gpsTimeMs = parseTaiwanTime(truck.Log_DTime);
      const isStale = Number.isFinite(gpsTimeMs) && (nowMs - gpsTimeMs) > STALE_DATA_MAX_AGE_MS;
      return {
        plate: truck.Car_Number,
        style: truck.Car_Style || '垃圾車',
        lat,
        lng,
        heading: parseFloat(truck.Log_Direct),
        time: truck.Log_DTime || '',
        gpsTimeMs,
        isStale,
        distance,
        homeDistance
      };
    })
    .filter(Boolean)
    // Live trucks sorted nearest-first; stale/offline trucks pushed to the end
    .sort((a, b) => (Number(a.isStale) - Number(b.isStale)) || (a.distance - b.distance));

  lastTruckCount = validTrucks.filter(t => !t.isStale).length;

  // Remove markers for trucks no longer present
  const activePlates = new Set(validTrucks.map(t => t.plate));
  for (const plate in truckMarkers) {
    if (!activePlates.has(plate)) {
      map.removeLayer(truckMarkers[plate]);
      delete truckMarkers[plate];
    }
  }

  if (validTrucks.length === 0) {
    truckCarousel.innerHTML = `
      <div class="truck-card glass-panel empty-state" style="margin:auto;">
        <p>目前附近無垃圾車行駛</p>
      </div>`;
    return;
  }

  const prevScrollLeft = truckCarousel.scrollLeft;
  let html = '';

  validTrucks.forEach(truck => {
    const { plate, style, lat, lng, heading, time, gpsTimeMs, distance, homeDistance } = truck;

    const trend = updateTruckTrend(truckHistory, plate, {
      lat,
      lng,
      distance,
      homeDistance,
      heading,
      gpsTimeMs,
      nowMs,
      alertLat: userConfig.alertCoords[0],
      alertLng: userConfig.alertCoords[1],
      homeLat: userConfig.homeCoords[0],
      homeLng: userConfig.homeCoords[1],
      alertRadius: userConfig.alertRadius
    });
    const { isApproaching, isLeaving, isStale, isTooFast, etaMsg: trendEtaMsg } = trend;
    const etaMsg = trendEtaMsg || '行駛中';
    let statusLabel = '監控中';

    let progress = Math.min(100, Math.max(0, (userConfig.alertRadius / Math.max(distance, 1)) * 100));
    if (distance <= userConfig.alertRadius) progress = 100;

    const isDanger = !isStale && distance <= userConfig.alertRadius && isApproaching;
    const badgeClass = (isStale || isLeaving || isTooFast) ? 'safe' : (isDanger ? 'danger' : (isApproaching ? 'approaching' : 'safe'));

    if (isStale) statusLabel = '訊號過期';
    else if (isLeaving) statusLabel = '已駛離';
    else if (isTooFast) statusLabel = '高速路過';
    else if (isDanger) statusLabel = '已進入範圍';
    else if (isApproaching) statusLabel = '靠近中';

    const cardClasses = `truck-card glass-panel${selectedPlate === plate ? ' selected' : ''}`;
    const cardStyle = isDanger
      ? 'border-color: var(--danger); box-shadow: 0 0 20px var(--danger-glow);'
      : ((isStale || isLeaving) ? 'opacity: 0.55;' : '');

    // Build Card
    html += `
      <div class="${cardClasses}" data-plate="${plate}" data-lat="${lat}" data-lng="${lng}" style="${cardStyle}">
        <div class="truck-header">
          <span class="truck-plate">${plate}</span>
          <span class="truck-badge ${badgeClass}">${statusLabel}</span>
        </div>
        <div class="truck-info">
          <span class="truck-time">📍 ${etaMsg}</span>
          <span class="truck-time">🕒 更新於 ${time.split(' ')[1] || time}</span>
        </div>
        <div class="distance-text" style="color: ${isDanger ? 'var(--danger)' : (isApproaching ? '#93c5fd' : 'var(--text-secondary)')}">${formatDistance(distance)}</div>
        <div class="distance-bar-container">
          <div class="distance-bar" style="width: ${progress}%; ${isDanger ? 'background: var(--danger);' : ((isStale || isLeaving) ? 'background: var(--text-muted);' : '')}"></div>
        </div>
      </div>
    `;

    // Update or create map marker in-place (avoids flickering & preserves open tooltips)
    const iconColor = (isStale || isLeaving) ? '#64748b' : (isDanger ? '#ef4444' : (isApproaching ? '#3b82f6' : '#cbd5e1'));
    const truckIcon = L.divIcon({
      className: 'custom-truck-icon',
      html: `<div style="font-size: 20px; opacity: ${isStale ? 0.4 : 1}; filter: drop-shadow(0 0 6px ${iconColor});">🚛</div>`,
      iconSize: [24, 24],
      iconAnchor: [12, 12]
    });
    const tooltipHtml = `<b>${plate}</b> (${statusLabel})<br>距離: ${formatDistance(distance)}`;

    if (truckMarkers[plate]) {
      truckMarkers[plate].setLatLng([lat, lng]);
      truckMarkers[plate].setIcon(truckIcon);
      truckMarkers[plate].setTooltipContent(tooltipHtml);
    } else {
      const marker = L.marker([lat, lng], { icon: truckIcon }).addTo(map);
      marker.bindTooltip(tooltipHtml, { direction: 'top' });
      marker.on('click', () => focusTruck(plate, lat, lng));
      truckMarkers[plate] = marker;
    }

    if (isDanger) addLog(`${style} (${plate}) 距離您 ${Math.round(distance)} 公尺，已進入警報範圍`, 'near');
  });

  truckCarousel.innerHTML = html;
  truckCarousel.scrollLeft = prevScrollLeft;

  // Bind click-to-focus on cards
  truckCarousel.querySelectorAll('.truck-card[data-plate]').forEach(card => {
    card.addEventListener('click', () => {
      focusTruck(card.dataset.plate, parseFloat(card.dataset.lat), parseFloat(card.dataset.lng));
    });
  });
}

// === UTILS ===
function getDistance(lat1, lon1, lat2, lon2) {
  const R = 6371e3;
  const φ1 = lat1 * Math.PI/180, φ2 = lat2 * Math.PI/180;
  const Δφ = (lat2-lat1) * Math.PI/180, Δλ = (lon2-lon1) * Math.PI/180;
  const a = Math.sin(Δφ/2) * Math.sin(Δφ/2) + Math.cos(φ1) * Math.cos(φ2) * Math.sin(Δλ/2) * Math.sin(Δλ/2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
  return R * c;
}

function setStatus(status) {
  statusDot.className = `pulse-dot ${status}`;
  if (status === 'active') {
    statusText.textContent = `掃描中 · ${lastTruckCount} 輛`;
    setTimeout(() => {
      if (statusDot.classList.contains('active')) {
        statusDot.className = 'pulse-dot idle';
        statusText.textContent = `監控中 · ${lastTruckCount} 輛`;
      }
    }, 2000);
  } else if (status === 'error') {
    statusText.textContent = '連線失敗';
  }
}

function addLog(msg, type = 'info') {
  const empty = alertList.querySelector('.empty-log');
  if (empty) empty.remove();
  
  const div = document.createElement('div');
  div.className = `alert-item ${type}`;
  const time = new Date().toLocaleTimeString('zh-TW', { hour12: false });
  div.innerHTML = `<span class="alert-time">${time}</span> <span>${msg}</span>`;
  
  alertList.insertBefore(div, alertList.firstChild);
  if (alertList.children.length > 50) alertList.removeChild(alertList.lastChild);
}

// === LINE BINDING ===
async function bindToLineBot(autoUserId) {
  const userId = autoUserId || myUserIdInput.value.trim();
  if (!userId) return;
  try {
    userConfig.userId = userId;
    await fetch('/api/bind-user', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId, config: { alertLat: userConfig.alertCoords[0], alertLng: userConfig.alertCoords[1], homeLat: userConfig.homeCoords[0], homeLng: userConfig.homeCoords[1], alertRadius: userConfig.alertRadius, alertAfterTime: userConfig.alertAfterTime, streetFilter: userConfig.streetFilter }})
    });
  } catch (err) { console.error('Bind err:', err); }
}

async function testLineMapAlert() {
  const userId = myUserIdInput.value.trim();
  if (!userId) return alert('缺少 LINE ID，請重新透過 LINE 點擊專屬連結進入。');
  const lat = alertLatInput.value, lng = alertLngInput.value;
  try {
    const res = await fetch('/api/test-line-map', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId, lat, lng })
    });
    if (res.ok) addLog('✓ 已傳送測試地圖至您的 LINE', 'info');
    else throw new Error(await res.text());
  } catch (err) {
    alert('發送失敗: ' + err.message);
  }
}

async function testEtaSimulation() {
  const userId = myUserIdInput.value.trim();
  if (!userId) return alert('缺少 LINE ID，請重新透過 LINE 點擊專屬連結進入。');
  
  testEtaBtn.disabled = true;
  const originalHtml = testEtaBtn.innerHTML;
  testEtaBtn.innerHTML = '模擬啟動中...請看 LINE (10秒後抵達)';
  
  const lat = alertLatInput.value, lng = alertLngInput.value;
  try {
    const res = await fetch('/api/test-eta-simulation', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId, lat, lng })
    });
    if (res.ok) addLog('✓ 已啟動模擬垃圾車，將於 10 秒後發送 ETA 警報至 LINE', 'info');
    else throw new Error(await res.text());
  } catch (err) {
    alert('啟動失敗: ' + err.message);
  }

  setTimeout(() => {
    testEtaBtn.disabled = false;
    testEtaBtn.innerHTML = originalHtml;
  }, 11000);
}
