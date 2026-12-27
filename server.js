import express from 'express';
import cors from 'cors';
import path from 'path';
import { fileURLToPath } from 'url';
import fs from 'fs';
import line from '@line/bot-sdk';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// LINE Bot configuration
const lineBotConfig = {
  channelAccessToken: 'IRFCE1yaiTbO7yvddrAYvfduTJalTj50nRF3Gi8LlyzP8bVYe3rGo0WyRMAHl97Yn03gY3Yx2S/LG5CynyJ8aVFDtYrFjjamhoIwduHffrfES3Ho/KrbT2ijrpXWsYh5HE4damkCWMRLGvZLl7S9bAdB04t89/1O/w1cDnyilFU=',
  channelSecret: '31b6EA1125b9ABF6034AAA321fFE732A2'
};

const lineBotClient = new line.Client(lineBotConfig);

// Data file paths
const usersDataFile = path.join(__dirname, 'users.json');

// Load users data
function loadUsersData() {
  try {
    if (fs.existsSync(usersDataFile)) {
      const data = fs.readFileSync(usersDataFile, 'utf8');
      return JSON.parse(data);
    }
  } catch (error) {
    console.error('Error loading users data:', error);
  }
  return {};
}

// Save users data
function saveUsersData(users) {
  try {
    fs.writeFileSync(usersDataFile, JSON.stringify(users, null, 2), 'utf8');
  } catch (error) {
    console.error('Error saving users data:', error);
  }
}


// API: Bind user to LINE
app.post('/api/bind-user', (req, res) => {
  const { userId, config } = req.body;

  if (!userId) {
    return res.status(400).json({ error: 'Missing userId' });
  }

  if (!lineBotClient) {
    return res.status(400).json({ error: 'LINE Bot not configured' });
  }

  try {
    const users = loadUsersData();
    users[userId] = {
      userId,
      ...config,
      boundAt: new Date().toISOString()
    };
    saveUsersData(users);

    console.log(`✓ User ${userId} bound successfully`);
    res.json({ success: true, message: 'User bound successfully' });
  } catch (error) {
    console.error('Error binding user:', error);
    res.status(500).json({ error: 'Failed to bind user', details: error.message });
  }
});

// API: Send alert to user
app.post('/api/send-alert', async (req, res) => {
  const { userId, message, lat, lng } = req.body;

  console.log(`\n[SEND ALERT] User: ${userId}, Message: ${message}`);
  console.log(`[SEND ALERT] lineBotClient exists: ${!!lineBotClient}`);

  if (!userId || !message) {
    console.log(`[SEND ALERT] Missing userId or message`);
    return res.status(400).json({ error: 'Missing userId or message' });
  }

  if (!lineBotClient) {
    console.log(`[SEND ALERT] LINE Bot not configured`);
    return res.status(400).json({ error: 'LINE Bot not configured' });
  }

  try {
    console.log(`[SEND ALERT] Pushing message...`);

    // Send text message
    await lineBotClient.pushMessage(userId, {
      type: 'text',
      text: message
    });

    // Send location if coordinates provided
    if (lat && lng) {
      await lineBotClient.pushMessage(userId, {
        type: 'location',
        title: '垃圾車位置',
        address: message,
        latitude: lat,
        longitude: lng
      });
    }

    console.log(`✅ [SEND ALERT] Success! Message sent to ${userId}`);
    res.json({ success: true });
  } catch (error) {
    console.error(`❌ [SEND ALERT] Error:`, error);
    res.status(500).json({ error: 'Failed to send alert', details: error.message });
  }
});

// API: Test LINE Map
app.post('/api/test-line-map', async (req, res) => {
  const { userId, lat, lng } = req.body;
  
  if (!userId) return res.status(400).json({ error: 'Missing userId' });
  if (!lineBotClient) return res.status(400).json({ error: 'LINE Bot not configured' });

  try {
    await lineBotClient.pushMessage(userId, {
      type: 'text',
      text: '📍 這是一則來自垃圾車雷達的測試地圖訊息！'
    });

    if (lat && lng) {
      await lineBotClient.pushMessage(userId, {
        type: 'location',
        title: '測試定位點',
        address: '您設定的警報中心點',
        latitude: parseFloat(lat),
        longitude: parseFloat(lng)
      });
    }

    console.log(`✅ [TEST MAP] Sent to ${userId}`);
    res.json({ success: true });
  } catch (error) {
    console.error(`❌ [TEST MAP] Error:`, error);
    res.status(500).json({ error: 'Failed to send test map', details: error.message });
  }
});

// API: Simulate Moving Truck for ETA testing
app.post('/api/test-eta-simulation', async (req, res) => {
  const { userId, lat, lng } = req.body;
  if (!userId || !lat || !lng) return res.status(400).json({ error: 'Missing data' });
  
  res.json({ success: true, message: 'Simulation started' });

  // Simulate a truck moving towards the user
  const plate = 'TEST-5566';
  const style = '模擬垃圾車';
  const startLat = parseFloat(lat) + 0.003; // ~330 meters away
  const startLng = parseFloat(lng) + 0.003;

  // Step 1: Initial position (distance ~470m)
  let fakeDistance = getDistance(parseFloat(lat), parseFloat(lng), startLat, startLng);
  if (!userTruckHistory[userId]) userTruckHistory[userId] = {};
  const simNow = Date.now();
  // Seed the same rolling-window shape updateTruckTrend expects (TREND_WINDOW samples),
  // otherwise this test path and the real polling path disagree on history[key]'s shape.
  userTruckHistory[userId][plate] = Array.from({ length: TREND_WINDOW - 1 }, (_, i) => ({
    distance: fakeDistance,
    time: simNow - (TREND_WINDOW - 1 - i) * 10000
  }));
  console.log(`[SIMULATION] Step 1: Truck at ${fakeDistance}m`);

  // Step 2: 10 seconds later, truck moved closer
  setTimeout(async () => {
    fakeDistance = 150; // moved to 150m (inside 200m alert radius)
    const { isApproaching, isLeaving, etaMsg } = updateTruckTrend(
      userTruckHistory[userId], plate, fakeDistance, Date.now()
    );

    // Send Alert
    if (lineBotClient && isApproaching) {
      try {
        await lineBotClient.pushMessage(userId, {
          type: 'text',
          text: `🚛 ${style} (${plate}) 正在靠近！\n📍 距離您 ${fakeDistance}公尺${etaMsg}\n\n(這是一則 ETA 模擬測試)`
        });
        console.log(`[SIMULATION] Step 2: Alert sent! ETA Msg: ${etaMsg}`);
      } catch (err) {
        console.error('[SIMULATION] Line error:', err);
      }
    } else {
      console.log(`[SIMULATION] Step 2: No alert (isApproaching=${isApproaching}, isLeaving=${isLeaving})`);
    }
  }, 10000); // 10 seconds later
});

// Fetch truck data from upstream API (with short-TTL cache + in-flight deduplication)
const TRUCK_CACHE_TTL_MS = 5000;
let truckDataCache = { data: null, fetchedAt: 0 };
let inFlightTruckFetch = null;

async function fetchTruckData() {
  const now = Date.now();
  if (truckDataCache.data && (now - truckDataCache.fetchedAt) < TRUCK_CACHE_TTL_MS) {
    return truckDataCache.data;
  }
  if (inFlightTruckFetch) return inFlightTruckFetch;

  inFlightTruckFetch = (async () => {
    const url = "https://customer-tw.eupfin.com/Eup_Servlet_Nuser_SOAP/Eup_Servlet_Nuser_SOAP";
    const param = {
      "Cust_ID": 5034553,
      "Team_ID": 5033122,
      "MethodName": "GetCarStatusGarbage"
    };

    const formData = new URLSearchParams();
    formData.append('Param', JSON.stringify(param));

    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded'
      },
      body: formData.toString()
    });

    if (!response.ok) {
      throw new Error(`HTTP error! status: ${response.status}`);
    }

    const json = await response.json();
    truckDataCache = { data: json, fetchedAt: Date.now() };
    return json;
  })();

  try {
    return await inFlightTruckFetch;
  } finally {
    inFlightTruckFetch = null;
  }
}

// API: Garbage truck data (original)
app.get('/api/garbage-trucks', async (req, res) => {
  try {
    const data = await fetchTruckData();
    res.json(data);
  } catch (error) {
    console.error('Error fetching garbage truck data:', error);
    res.status(500).json({ error: 'Failed to fetch truck data', details: error.message });
  }
});

// API: Receive truck data from external source
app.post('/api/receive-truck-data', async (req, res) => {
  const { trucks } = req.body;

  if (!trucks || !Array.isArray(trucks)) {
    return res.status(400).json({ error: 'Invalid format' });
  }

  try {
    // Check alerts for each user
    const users = loadUsersData();

    for (const userId in users) {
      const userConfig = users[userId];
      if (!userConfig || !userConfig.alertLat || !userConfig.alertLng) continue;
      if (userConfig.enabled === false) continue; // Skip if disabled

      for (const truck of trucks) {
        const plate = truck.Car_Number;
        const style = truck.Car_Style || '垃圾車';
        const lat = parseFloat(truck.Log_GISY);
        const lng = parseFloat(truck.Log_GISX);

        if (isNaN(lat) || isNaN(lng)) continue;

        // Calculate distance
        const distance = getDistance(
          userConfig.alertLat, userConfig.alertLng,
          lat, lng
        );

        // Check if in range
        if (distance <= userConfig.alertRadius) {
          // Check time
          if (userConfig.alertAfterTime) {
            const now = new Date();
            const [h, m] = userConfig.alertAfterTime.split(':').map(Number);
            const target = new Date();
            target.setHours(h, m, 0, 0);
            if (now < target) continue;
          }

          // Send alert with location
          if (lineBotClient) {
            try {
              // Send text message
              await lineBotClient.pushMessage(userId, {
                type: 'text',
                text: `🚛 ${style} (${plate})\n距離您只有 ${distance}公尺！`
              });

              // Send location with map
              await lineBotClient.pushMessage(userId, {
                type: 'location',
                title: `${style} - ${plate}`,
                address: `距離 ${distance}公尺`,
                latitude: lat,
                longitude: lng
              });

              console.log(`📱 Alert + location sent to ${userId}`);
            } catch (error) {
              console.error(`Failed to send alert to ${userId}:`, error);
            }
          }
        }
      }
    }

    res.json({ success: true, message: `Processed ${trucks.length} trucks` });
  } catch (error) {
    console.error('Error processing truck data:', error);
    res.status(500).json({ error: 'Failed to process', details: error.message });
  }
});

// Helper: Calculate distance (Haversine)
function getDistance(lat1, lon1, lat2, lon2) {
  const R = 6371e3;
  const phi1 = lat1 * Math.PI / 180;
  const phi2 = lat2 * Math.PI / 180;
  const deltaPhi = (lat2 - lat1) * Math.PI / 180;
  const deltaLambda = (lon2 - lon1) * Math.PI / 180;

  const a = Math.sin(deltaPhi / 2) * Math.sin(deltaPhi / 2) +
            Math.cos(phi1) * Math.cos(phi2) *
            Math.sin(deltaLambda / 2) * Math.sin(deltaLambda / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));

  return Math.round(R * c);
}

// Reverse geocoding (with cache) for street-name filtering
const geocodeCache = {};

async function getStreetName(lat, lng) {
  const cacheKey = `${lat.toFixed(4)},${lng.toFixed(4)}`;
  if (geocodeCache[cacheKey] !== undefined) return geocodeCache[cacheKey];

  try {
    const response = await fetch(
      `https://nominatim.openstreetmap.org/reverse?format=json&lat=${lat}&lon=${lng}&zoom=18&addressdetails=1`,
      {
        headers: {
          'Accept-Language': 'zh-TW',
          'User-Agent': 'garbage-truck-alert/1.0'
        }
      }
    );
    if (!response.ok) return '';
    const data = await response.json();
    const street = data.address ? (data.address.road || data.address.suburb || data.address.neighbourhood || '') : '';
    geocodeCache[cacheKey] = street;
    return street;
  } catch (error) {
    console.error('Geocoding error:', error);
    return '';
  }
}

async function geocodeQuery(q) {
  const response = await fetch(
    `https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(q)}&countrycodes=tw&limit=1&addressdetails=1`,
    {
      headers: {
        'Accept-Language': 'zh-TW',
        'User-Agent': 'garbage-truck-alert/1.0'
      }
    }
  );
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const results = await response.json();
  return results && results.length > 0 ? results[0] : null;
}

// API: Forward geocode a typed address into coordinates (for setting home/alert
// location by typing an address instead of using GPS or dragging the map pin).
//
// Nominatim's OSM data for Taiwan is sparse at house-number level — a normal address
// like "信義路五段7號" often returns zero results even though the road itself is well
// mapped. So if the full query misses, we strip the house number ("XX號" and anything
// after it) and retry against just the road/area, which usually succeeds — close enough
// for an alert radius, and the user can nudge the pin on the map afterward if needed.
app.get('/api/geocode', async (req, res) => {
  const q = (req.query.q || '').trim();
  if (!q) return res.status(400).json({ error: 'Missing q' });

  try {
    let best = await geocodeQuery(q);
    let approximate = false;

    if (!best) {
      const withoutHouseNumber = q.replace(/\d+(?:之\d+)?號.*$/, '').trim();
      if (withoutHouseNumber && withoutHouseNumber !== q) {
        best = await geocodeQuery(withoutHouseNumber);
        approximate = !!best;
      }
    }

    if (!best) {
      return res.status(404).json({ error: '找不到這個地址，請試試更完整的地址（例如加上縣市、鄉鎮區）' });
    }

    res.json({
      lat: parseFloat(best.lat),
      lng: parseFloat(best.lon),
      displayName: best.display_name,
      approximate // true if we only matched the road, not the exact house number
    });
  } catch (error) {
    console.error('Forward geocoding error:', error);
    res.status(500).json({ error: '地址查詢失敗，請稍後再試' });
  }
});

// Server-side proximity polling — runs independently of any open browser tab.
// Cooldowns are kept in memory per (user, plate) pair; they reset if the process restarts.
const alertCooldowns = {};
const userTruckHistory = {}; // { userId: { plate: [{ distance, time }, ...] } } — rolling window, oldest first
const servedTruckDates = {}; // { userId: { plate: 'YYYY-MM-DD' } } — once alerted, suppress re-alerts same day (e.g. truck passing again on its way back)
const ALERT_COOLDOWN_MS = 3 * 60 * 1000;

// GPS on these trucks jitters ~5-15m even standing still, so a single 10s sample pair
// is not enough to tell "approaching" from noise. We keep a short rolling window and
// only call it approaching/leaving once the net change across the window is large
// enough to not plausibly be jitter, and cap the implied speed to reject GPS glitches.
const TREND_WINDOW = 3;               // samples kept per truck
const MIN_APPROACH_DROP_M = 15;       // net distance drop across the window to call it "approaching"
const MIN_LEAVE_RISE_M = 15;          // net distance rise across the window to call it "leaving"
const MAX_PLAUSIBLE_SPEED_MPS = 15;   // ~54 km/h; anything faster in a neighborhood is a GPS glitch, not the truck

function updateTruckTrend(history, key, distance, nowMs) {
  if (!history[key]) history[key] = [];
  const samples = history[key];

  if (samples.length > 0) {
    const prev = samples[samples.length - 1];
    const dt = (nowMs - prev.time) / 1000;
    if (dt > 0 && Math.abs(prev.distance - distance) / dt > MAX_PLAUSIBLE_SPEED_MPS) {
      // Implausible GPS jump — drop the whole window rather than let a glitch poison the trend.
      history[key] = [{ distance, time: nowMs }];
      return { isApproaching: false, isLeaving: false, etaMsg: '', speedMps: 0 };
    }
  }

  samples.push({ distance, time: nowMs });
  if (samples.length > TREND_WINDOW) samples.shift();

  if (samples.length < TREND_WINDOW) {
    return { isApproaching: false, isLeaving: false, etaMsg: '', speedMps: 0 };
  }

  const oldest = samples[0];
  const newest = samples[samples.length - 1];
  const timeDiffSec = (newest.time - oldest.time) / 1000;
  if (timeDiffSec <= 0) return { isApproaching: false, isLeaving: false, etaMsg: '', speedMps: 0 };

  const distDiff = oldest.distance - newest.distance; // positive = net approach across the window
  const speed = distDiff / timeDiffSec;

  const isLeaving = distDiff <= -MIN_LEAVE_RISE_M;
  const isApproaching = !isLeaving && distDiff >= MIN_APPROACH_DROP_M && speed > 0.3;

  let etaMsg = '';
  if (isApproaching) {
    const etaMin = Math.ceil((newest.distance / speed) / 60);
    etaMsg = `\n⏱️ 預估 ${etaMin} 分鐘後抵達 (時速約 ${(speed * 3.6).toFixed(1)} km/h)`;
  }

  return { isApproaching, isLeaving, etaMsg, speedMps: speed };
}

function todayStr() {
  return new Date().toDateString();
}

let pollStatus = { lastRunAt: null, lastTruckCount: 0, lastError: null };

async function checkTruckProximity() {
  if (!lineBotClient) return;

  let data;
  try {
    data = await fetchTruckData();
  } catch (error) {
    console.error('[POLL] Failed to fetch truck data:', error);
    pollStatus = { ...pollStatus, lastRunAt: new Date().toISOString(), lastError: error.message };
    return;
  }

  if (!data || !data.status || !Array.isArray(data.result)) {
    pollStatus = { lastRunAt: new Date().toISOString(), lastTruckCount: 0, lastError: 'Invalid response format' };
    return;
  }

  const trucks = data.result;
  const users = loadUsersData();

  for (const userId in users) {
    const userConfig = users[userId];
    if (!userConfig || userConfig.enabled === false) continue;
    if (!userConfig.alertLat || !userConfig.alertLng) continue;

    for (const truck of trucks) {
      const plate = truck.Car_Number;
      const style = truck.Car_Style || '垃圾車';
      const lat = parseFloat(truck.Log_GISY);
      const lng = parseFloat(truck.Log_GISX);
      if (isNaN(lat) || isNaN(lng)) continue;

      const distance = getDistance(userConfig.alertLat, userConfig.alertLng, lat, lng);
      const trackRange = Math.max(userConfig.alertRadius * 3, 1500);
      if (distance > trackRange) continue;

      // Record trend BEFORE checking alertRadius so approaching trucks are recognized
      // the instant they cross into alertRadius, instead of waiting 20-30s for TREND_WINDOW.
      if (!userTruckHistory[userId]) userTruckHistory[userId] = {};
      const history = userTruckHistory[userId];
      const nowMs = Date.now();
      const { isApproaching, etaMsg } = updateTruckTrend(history, plate, distance, nowMs);

      if (distance > userConfig.alertRadius) continue;

      if (userConfig.alertAfterTime) {
        const [h, m] = userConfig.alertAfterTime.split(':').map(Number);
        const nowTime = new Date();
        const targetTime = new Date();
        targetTime.setHours(h, m, 0, 0);
        if (nowTime < targetTime) continue;
      }

      let roadInfo = '';
      if (userConfig.streetFilter) {
        const streetName = await getStreetName(lat, lng);
        if (!streetName || !streetName.includes(userConfig.streetFilter)) continue;
        roadInfo = `在 ${streetName} `;
      }

      if (!isApproaching) {
        // Not leaving necessarily, but not confirmed approaching either (could be idling,
        // wandering nearby, or still building up the confirmation window) — don't alert on it.
        continue;
      }

      // Already alerted for this exact truck today (e.g. it already came by and this is it
      // passing again on the way back) — don't alert again until tomorrow.
      if (!servedTruckDates[userId]) servedTruckDates[userId] = {};
      if (servedTruckDates[userId][plate] === todayStr()) continue;

      const cooldownKey = `${userId}::${plate}`;
      if (nowMs - (alertCooldowns[cooldownKey] || 0) < ALERT_COOLDOWN_MS) continue;
      alertCooldowns[cooldownKey] = nowMs;
      servedTruckDates[userId][plate] = todayStr();

      try {
        await lineBotClient.pushMessage(userId, {
          type: 'text',
          text: `🚛 ${style} (${plate}) ${roadInfo}正在靠近！\n📍 距離您 ${distance}公尺${etaMsg}`
        });
        await lineBotClient.pushMessage(userId, {
          type: 'location',
          title: `${style} - ${plate}`,
          address: `距離 ${distance}公尺`,
          latitude: lat,
          longitude: lng
        });
        console.log(`📱 [POLL] Alert sent to ${userId} for ${plate}`);
      } catch (error) {
        console.error(`[POLL] Failed to send alert to ${userId}:`, error);
      }
    }
  }

  pollStatus = { lastRunAt: new Date().toISOString(), lastTruckCount: trucks.length, lastError: null };
}

// API: Check server-side polling health
app.get('/api/poll-status', (req, res) => {
  res.json(pollStatus);
});

// LINE Bot Webhook
app.post('/api/line-webhook', (req, res) => {
  res.status(200).json({ ok: true });

  if (!lineBotClient || !req.body || !req.body.events) return;

  Promise.all(req.body.events.map(async event => {
    if (event.type === 'message' && event.message.type === 'text') {
      const text = event.message.text.toLowerCase();
      const userId = event.source.userId;

      console.log(`📱 Message from ${userId}: ${text}`);

      if (text.includes('關閉') || text.includes('disable')) {
        // Disable alerts for this user
        const users = loadUsersData();
        if (users[userId]) {
          users[userId].enabled = false;
          saveUsersData(users);
          return lineBotClient.replyMessage(event.replyToken, {
            type: 'text',
            text: '✓ 已關閉警報。發送「啟用」恢復。'
          });
        }
      } else if (text.includes('啟用') || text.includes('enable')) {
        // Enable alerts for this user
        const users = loadUsersData();
        if (users[userId]) {
          users[userId].enabled = true;
          saveUsersData(users);
          return lineBotClient.replyMessage(event.replyToken, {
            type: 'text',
            text: '✓ 已啟用警報。'
          });
        }
      } else if (text.includes('位置') || text.includes('查詢') || text.includes('在哪')) {
        // Report the current nearest trucks relative to this user's alert point
        const users = loadUsersData();
        const cfg = users[userId];
        if (!cfg || !cfg.alertLat || !cfg.alertLng) {
          return lineBotClient.replyMessage(event.replyToken, {
            type: 'text',
            text: `尚未設定警報點，請先點擊下方連結設定：\nhttp://161.33.139.18/?uid=${userId}`
          });
        }

        try {
          const data = await fetchTruckData();
          const trucks = (data && data.status && Array.isArray(data.result)) ? data.result : [];
          const nearby = trucks
            .map(t => {
              const lat = parseFloat(t.Log_GISY), lng = parseFloat(t.Log_GISX);
              if (isNaN(lat) || isNaN(lng)) return null;
              return {
                plate: t.Car_Number,
                style: t.Car_Style || '垃圾車',
                distance: getDistance(cfg.alertLat, cfg.alertLng, lat, lng)
              };
            })
            .filter(Boolean)
            .sort((a, b) => a.distance - b.distance)
            .slice(0, 3);

          if (nearby.length === 0) {
            return lineBotClient.replyMessage(event.replyToken, {
              type: 'text',
              text: '📡 目前查無任何垃圾車回報位置，可能都不在線上。'
            });
          }

          const lines = nearby.map(t => `🚛 ${t.style} (${t.plate})：距離您的警報點約 ${t.distance} 公尺`);
          return lineBotClient.replyMessage(event.replyToken, {
            type: 'text',
            text: `📍 目前最近的垃圾車：\n\n${lines.join('\n')}`
          });
        } catch (err) {
          console.error('[QUERY] Failed to fetch truck data:', err);
          return lineBotClient.replyMessage(event.replyToken, {
            type: 'text',
            text: '⚠️ 查詢垃圾車位置失敗，請稍後再試。'
          });
        }
      } else if (text.includes('網址') || text.includes('連結') || text.includes('設定')) {
        // Explicit request for the setup link (same as the default fallback below)
        return lineBotClient.replyMessage(event.replyToken, {
          type: 'text',
          text: `請點擊下方專屬連結設定您的垃圾車警報：\nhttp://161.33.139.18/?uid=${userId}`
        });
      } else {
        // Default reply to any other message: send the setup link
        return lineBotClient.replyMessage(event.replyToken, {
          type: 'text',
          text: `請點擊下方專屬連結設定您的垃圾車警報：\nhttp://161.33.139.18/?uid=${userId}\n\n💡 你也可以直接傳「位置」查詢目前最近的垃圾車`
        });
      }
    }
    return Promise.resolve();
  })).catch(err => console.error('Webhook error:', err));
});



app.listen(PORT, () => {
  console.log(`Server running at http://localhost:${PORT}`);
  console.log(`Webhook: http://localhost:${PORT}/api/line-webhook`);
});

// Server-side polling loop — keeps checking truck proximity even with no browser open.
const POLL_INTERVAL_MS = 10000;
checkTruckProximity();
setInterval(checkTruckProximity, POLL_INTERVAL_MS);
