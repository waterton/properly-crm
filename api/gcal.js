export const config = {
  api: {
    bodyParser: {
      sizeLimit: '20mb'
    }
  }
};

// Google Calendar API - create, update, delete events
async function verifyUser(req) {
  var authHeader = req.headers['authorization'] || '';
  var token = authHeader.indexOf('Bearer ') === 0 ? authHeader.slice(7) : '';
  var supaUrl = process.env.SUPA_URL || 'https://fgkilooomlozhwfnvjze.supabase.co';
  var anon = process.env.SUPA_KEY || 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImZna2lsb29vbWxvemh3Zm52anplIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODA3NTc0NTIsImV4cCI6MjA5NjMzMzQ1Mn0.owQk8Vy3Vcs8n8c0sI0fXQYmjpAy14hev8lDt4g5iZE';
  if (!token || token === anon) return false;
  try {
    var r = await fetch(supaUrl + '/auth/v1/user', { headers: { apikey: anon, Authorization: 'Bearer ' + token } });
    if (!r.ok) return false;
    var u = await r.json();
    return !!(u && u.id);
  } catch (e) { return false; }
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(200).end();

  if (!(await verifyUser(req))) return res.status(401).json({ error: 'Sign in required.' });

  if (typeof req.body === 'string') {
    try { req.body = JSON.parse(req.body); } catch(e) {}
  }

  const { action, event, eventId, calendarId } = req.body || {};
  let memberId = (req.body || {}).memberId;
  const supaUrl = process.env.SUPA_URL || 'https://fgkilooomlozhwfnvjze.supabase.co';
  const supaKey = process.env.SUPA_SERVICE_KEY || process.env.SUPA_KEY || 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImZna2lsb29vbWxvemh3Zm52anplIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODA3NTc0NTIsImV4cCI6MjA5NjMzMzQ1Mn0.owQk8Vy3Vcs8n8c0sI0fXQYmjpAy14hev8lDt4g5iZE';
  const clientId = process.env.GOOGLE_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
  const cal = calendarId || 'primary';

  // Is Zoom set up? (the scheduling form uses this to offer / explain the Zoom option)
  if (action === 'meeting_status') return res.status(200).json({ zoom: zoomConfigured() });
  if (action === 'meeting_create' || action === 'meeting_cancel') {
    try { return await handleMeeting(req, res, action); } catch (e) { return res.status(500).json({ error: e.message }); }
  }

  if (!memberId) return res.status(400).json({ error: 'memberId required' });

  try {
    // Get token from Supabase
    const tokenResp = await fetch(supaUrl + '/rest/v1/gmail_tokens?member_id=eq.' + memberId, {
      headers: { 'apikey': supaKey, 'Authorization': 'Bearer ' + supaKey, 'Accept': 'application/json' }
    });
    const tokenRaw = await tokenResp.text();
    let tokenData;
    try { tokenData = JSON.parse(tokenRaw); } catch(e) {
      return res.status(500).json({ error: 'Supabase error: ' + tokenRaw.substring(0, 100) });
    }
    if (!Array.isArray(tokenData) || !tokenData[0]) {
      return res.status(401).json({ error: 'Gmail not connected. Please connect Gmail first to enable calendar sync.' });
    }

    let tokenRecord = tokenData[0];
    let accessToken = tokenRecord.access_token;

    // Refresh if expired
    if (!accessToken || Date.now() >= (tokenRecord.expires_at - 60000)) {
      const refreshResp = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          refresh_token: tokenRecord.refresh_token,
          client_id: clientId,
          client_secret: clientSecret,
          grant_type: 'refresh_token'
        }).toString()
      });
      const newTokens = await refreshResp.json();
      if (newTokens.error) return res.status(401).json({ error: 'Token refresh failed: ' + newTokens.error_description });
      accessToken = newTokens.access_token;
      tokenRecord.access_token = accessToken;
      tokenRecord.expires_at = Date.now() + ((newTokens.expires_in || 3600) * 1000);
      await fetch(supaUrl + '/rest/v1/gmail_tokens', {
        method: 'POST',
        headers: { 'apikey': supaKey, 'Authorization': 'Bearer ' + supaKey, 'Content-Type': 'application/json', 'Prefer': 'resolution=merge-duplicates' },
        body: JSON.stringify([tokenRecord])
      });
    }

    const calBase = 'https://www.googleapis.com/calendar/v3/calendars/' + encodeURIComponent(cal);
    const headers = { 'Authorization': 'Bearer ' + accessToken, 'Content-Type': 'application/json' };

    if (action === 'create') {
      // Build Google Calendar event from CRM event data
      const gcalEvent = buildGCalEvent(event);
      const resp = await fetch(calBase + '/events', {
        method: 'POST', headers,
        body: JSON.stringify(gcalEvent)
      });
      const data = await resp.json();
      if (data.error) return res.status(400).json({ error: data.error.message });
      return res.status(200).json({ success: true, gcalId: data.id, link: data.htmlLink });
    }

    if (action === 'update') {
      const gcalEvent = buildGCalEvent(event);
      const resp = await fetch(calBase + '/events/' + eventId, {
        method: 'PUT', headers,
        body: JSON.stringify(gcalEvent)
      });
      const data = await resp.json();
      if (data.error) return res.status(400).json({ error: data.error.message });
      return res.status(200).json({ success: true, gcalId: data.id, link: data.htmlLink });
    }

    if (action === 'delete') {
      await fetch(calBase + '/events/' + eventId, { method: 'DELETE', headers });
      return res.status(200).json({ success: true });
    }

    if (action === 'list') {
      // List upcoming events for display in CRM
      const now = new Date().toISOString();
      // timeZone=America/Denver: return times in Utah time, so the HH:MM we read below is local even if
      // the Google account's own calendar time zone is set to something else (e.g. UTC).
      const resp = await fetch(calBase + '/events?maxResults=50&orderBy=startTime&singleEvents=true&timeZone=America%2FDenver&timeMin=' + encodeURIComponent(now), { headers });
      const data = await resp.json();
      if (data.error) return res.status(400).json({ error: data.error.message });
      const events = (data.items || []).map(e => ({
        gcalId: e.id,
        title: e.summary || '(No title)',
        date: e.start.date || (e.start.dateTime ? e.start.dateTime.substring(0,10) : ''),
        time: e.start.dateTime ? e.start.dateTime.substring(11,16) : '',
        endTime: e.end.dateTime ? e.end.dateTime.substring(11,16) : '',
        description: e.description || '',
        link: e.htmlLink,
        location: e.location || ''
      }));
      return res.status(200).json({ events });
    }

    return res.status(400).json({ error: 'Unknown action: ' + action });

  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}

function buildGCalEvent(ev) {
  // Build date/time objects
  let start, end;
  if (ev.time) {
    start = { dateTime: ev.date + 'T' + ev.time + ':00', timeZone: 'America/Denver' };
    const endTime = ev.endTime || addHour(ev.time);
    end = { dateTime: ev.date + 'T' + endTime + ':00', timeZone: 'America/Denver' };
  } else {
    start = { date: ev.date };
    end = { date: ev.date };
  }

  return {
    summary: ev.title,
    description: buildDescription(ev),
    start,
    end,
    location: ev.address || ev.location || '',
    colorId: getColorId(ev.type),
    reminders: {
      useDefault: false,
      overrides: [
        { method: 'email', minutes: 24 * 60 },
        { method: 'popup', minutes: 30 }
      ]
    }
  };
}

function addHour(time) {
  const parts = time.split(':');
  let h = parseInt(parts[0]) + 1;
  if (h >= 24) h = 23;
  return String(h).padStart(2,'0') + ':' + parts[1];
}

function buildDescription(ev) {
  const lines = ['Created by Properly CRM - Palacios Baker Real Estate'];
  if (ev.clientName) lines.push('Client: ' + ev.clientName);
  if (ev.address) lines.push('Property: ' + ev.address);
  if (ev.notes) lines.push('Notes: ' + ev.notes);
  if (ev.type) lines.push('Type: ' + ev.type);
  return lines.join('\n');
}

function getColorId(type) {
  const colors = {
    deadline: '11',      // red
    followup: '10',      // green
    closing: '11',       // red
    showing: '7',        // teal
    consultation: '9',   // blueberry
    openhouse: '6',      // banana
    call: '8',           // graphite
    meeting: '9',        // blueberry
    transaction: '5',    // banana
    custom: '1'          // lavender
  };
  return colors[type] || '1';
}


// ===================== MEETINGS (Zoom / Google Meet / in person) =====================
// meeting_create: makes the video meeting (Zoom or Meet), puts it on the organizer's Google Calendar
// with the client and team invited (Google emails them the invite), and saves it in `meetings`.
// The client's reminder emails (day before, 1 hour before) are sent by api/run-drips.js.
// Zoom needs a Server-to-Server OAuth app: env ZOOM_ACCOUNT_ID, ZOOM_CLIENT_ID, ZOOM_CLIENT_SECRET
// (+ optional ZOOM_USER_EMAIL = which Zoom user hosts; otherwise the first active user).
const SUPA = () => process.env.SUPA_URL || 'https://fgkilooomlozhwfnvjze.supabase.co';
const SVC = () => process.env.SUPA_SERVICE_KEY || process.env.SUPA_KEY;
function svcHeaders(extra) { return Object.assign({ apikey: SVC(), Authorization: 'Bearer ' + SVC(), 'Content-Type': 'application/json', Accept: 'application/json' }, extra || {}); }
function zoomConfigured() { return !!(process.env.ZOOM_ACCOUNT_ID && process.env.ZOOM_CLIENT_ID && process.env.ZOOM_CLIENT_SECRET); }

async function googleToken(memberId) {
  const r = await fetch(SUPA() + '/rest/v1/gmail_tokens?member_id=eq.' + encodeURIComponent(memberId), { headers: svcHeaders() });
  const rows = await r.json();
  if (!Array.isArray(rows) || !rows[0]) throw new Error('That Google account is not connected (Gmail tab).');
  const t = rows[0];
  if (t.access_token && Date.now() < (t.expires_at - 60000)) return t;
  const rr = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ refresh_token: t.refresh_token, client_id: process.env.GOOGLE_CLIENT_ID, client_secret: process.env.GOOGLE_CLIENT_SECRET, grant_type: 'refresh_token' }).toString() });
  const nt = await rr.json();
  if (nt.error) throw new Error('Google connection expired for ' + (t.email || 'that account') + ' — reconnect it on the Gmail tab.');
  t.access_token = nt.access_token; t.expires_at = Date.now() + (nt.expires_in || 3600) * 1000;
  await fetch(SUPA() + '/rest/v1/gmail_tokens', { method: 'POST', headers: svcHeaders({ Prefer: 'resolution=merge-duplicates' }), body: JSON.stringify([t]) });
  return t;
}

async function zoomToken() {
  const basic = Buffer.from(process.env.ZOOM_CLIENT_ID + ':' + process.env.ZOOM_CLIENT_SECRET).toString('base64');
  const r = await fetch('https://zoom.us/oauth/token?grant_type=account_credentials&account_id=' + encodeURIComponent(process.env.ZOOM_ACCOUNT_ID),
    { method: 'POST', headers: { Authorization: 'Basic ' + basic } });
  const j = await r.json();
  if (!j.access_token) throw new Error('Zoom sign-in failed: ' + (j.reason || j.error || r.status));
  return j.access_token;
}
async function zoomHost(tok) {
  if (process.env.ZOOM_USER_EMAIL) return process.env.ZOOM_USER_EMAIL;
  const r = await fetch('https://api.zoom.us/v2/users?status=active&page_size=1', { headers: { Authorization: 'Bearer ' + tok } });
  const j = await r.json();
  if (!j.users || !j.users[0]) throw new Error('Could not find a Zoom user to host the meeting (set ZOOM_USER_EMAIL).');
  return j.users[0].id;
}

// Mountain wall time -> UTC ISO (handles daylight saving).
function mtnIso(date, time) {
  const [h, m] = time.split(':').map(Number);
  const guess = Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10), h, m);
  const off = (ms) => { const p = {}; new Intl.DateTimeFormat('en-US', { timeZone: 'America/Denver', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(new Date(ms)).forEach(x => { p[x.type] = x.value; }); return Math.round((Date.UTC(+p.year, +p.month - 1, +p.day, (+p.hour) % 24, +p.minute) - ms) / 60000); };
  let t = guess - off(guess) * 60000; t = guess - off(t) * 60000;
  return new Date(t).toISOString();
}
function wall(date, time, addMin) {
  const d = new Date(Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10), +time.slice(0, 2), +time.slice(3, 5)) + (addMin || 0) * 60000);
  return d.toISOString().slice(0, 19);
}

async function handleMeeting(req, res, action) {
  const b = req.body || {};
  if (action === 'meeting_cancel') {
    const rows = await (await fetch(SUPA() + '/rest/v1/meetings?id=eq.' + encodeURIComponent(b.id), { headers: svcHeaders() })).json();
    const m = Array.isArray(rows) && rows[0];
    if (!m) return res.status(404).json({ error: 'Meeting not found' });
    const problems = [];
    if (m.gcal_event_id && m.organizer_member_id) {
      try {
        const t = await googleToken(m.organizer_member_id);
        await fetch('https://www.googleapis.com/calendar/v3/calendars/primary/events/' + encodeURIComponent(m.gcal_event_id) + '?sendUpdates=all', { method: 'DELETE', headers: { Authorization: 'Bearer ' + t.access_token } });
      } catch (e) { problems.push('Calendar: ' + e.message); }
    }
    if (m.provider === 'zoom' && m.zoom_meeting_id && zoomConfigured()) {
      try { const zt = await zoomToken(); await fetch('https://api.zoom.us/v2/meetings/' + encodeURIComponent(m.zoom_meeting_id), { method: 'DELETE', headers: { Authorization: 'Bearer ' + zt } }); }
      catch (e) { problems.push('Zoom: ' + e.message); }
    }
    await fetch(SUPA() + '/rest/v1/meetings?id=eq.' + encodeURIComponent(m.id), { method: 'PATCH', headers: svcHeaders({ Prefer: 'return=minimal' }), body: JSON.stringify({ status: 'cancelled' }) });
    return res.status(200).json({ ok: true, problems: problems });
  }

  // ---- create ----
  const m = b.meeting || {};
  if (!/^\d{4}-\d{2}-\d{2}$/.test(m.date || '') || !/^\d{2}:\d{2}$/.test(m.time || '')) return res.status(400).json({ error: 'Pick a date and time.' });
  const dur = Math.max(5, Math.min(480, parseInt(m.duration) || 30));
  const provider = ['zoom', 'meet', 'in_person'].indexOf(m.provider) >= 0 ? m.provider : 'meet';
  const organizer = String(b.memberId || '');
  if (!organizer) return res.status(400).json({ error: 'Pick whose calendar it goes on.' });
  const attendees = (Array.isArray(m.attendees) ? m.attendees : []).map(e => String(e || '').trim().toLowerCase()).filter(e => /@/.test(e));
  const title = String(m.title || 'Meeting').slice(0, 200);

  let joinUrl = '', zoomId = null, zoomPwd = null;
  if (provider === 'zoom') {
    if (!zoomConfigured()) return res.status(400).json({ error: 'Zoom isn’t connected yet. Pick Google Meet, or finish the Zoom setup first.' });
    const zt = await zoomToken();
    const host = await zoomHost(zt);
    const zr = await fetch('https://api.zoom.us/v2/users/' + encodeURIComponent(host) + '/meetings', {
      method: 'POST', headers: { Authorization: 'Bearer ' + zt, 'Content-Type': 'application/json' },
      body: JSON.stringify({ topic: title, type: 2, start_time: wall(m.date, m.time), timezone: 'America/Denver', duration: dur,
        settings: { join_before_host: true, waiting_room: false, mute_upon_entry: false, auto_recording: m.record ? 'cloud' : 'none' } })
    });
    const zj = await zr.json();
    if (!zj.join_url) return res.status(400).json({ error: 'Zoom could not create the meeting: ' + (zj.message || zr.status) });
    joinUrl = zj.join_url; zoomId = String(zj.id); zoomPwd = zj.password || null;
  }

  const gt = await googleToken(organizer);
  const desc = [m.notes ? String(m.notes) : '', joinUrl ? 'Join Zoom: ' + joinUrl + (zoomPwd ? '\nPasscode: ' + zoomPwd : '') : '', 'Scheduled by Palacios Baker Real Estate']
    .filter(Boolean).join('\n\n');
  const ev = {
    summary: title, description: desc,
    start: { dateTime: wall(m.date, m.time), timeZone: 'America/Denver' },
    end: { dateTime: wall(m.date, m.time, dur), timeZone: 'America/Denver' },
    location: provider === 'zoom' ? joinUrl : provider === 'in_person' ? String(m.location || '') : '',
    attendees: attendees.map(e => ({ email: e })),
    reminders: { useDefault: false, overrides: [{ method: 'popup', minutes: 30 }] },
    colorId: '9'
  };
  if (provider === 'meet') ev.conferenceData = { createRequest: { requestId: 'pb' + Date.now() + Math.floor(Math.random() * 1e6), conferenceSolutionKey: { type: 'hangoutsMeet' } } };
  const gr = await fetch('https://www.googleapis.com/calendar/v3/calendars/primary/events?sendUpdates=all' + (provider === 'meet' ? '&conferenceDataVersion=1' : ''), {
    method: 'POST', headers: { Authorization: 'Bearer ' + gt.access_token, 'Content-Type': 'application/json' }, body: JSON.stringify(ev) });
  const gj = await gr.json();
  if (gj.error) {
    if (zoomId) { try { const zt = await zoomToken(); await fetch('https://api.zoom.us/v2/meetings/' + zoomId, { method: 'DELETE', headers: { Authorization: 'Bearer ' + zt } }); } catch (e) {} }
    return res.status(400).json({ error: 'Google Calendar: ' + gj.error.message });
  }
  if (provider === 'meet') joinUrl = gj.hangoutLink || ((gj.conferenceData && gj.conferenceData.entryPoints || []).find(x => x.entryPointType === 'video') || {}).uri || '';

  const row = { id: Date.now(), contact_id: m.contactId || null, title: title, start_at: mtnIso(m.date, m.time), date: m.date, time: m.time, duration_min: dur,
    provider: provider, location: provider === 'in_person' ? String(m.location || '') : null, join_url: joinUrl || null, zoom_meeting_id: zoomId, zoom_password: zoomPwd,
    gcal_event_id: gj.id, organizer_member_id: organizer, attendees: attendees, notes: m.notes || null, status: 'scheduled', created_by: b.createdBy || null };
  const sr = await fetch(SUPA() + '/rest/v1/meetings', { method: 'POST', headers: svcHeaders({ Prefer: 'return=representation' }), body: JSON.stringify([row]) });
  const saved = await sr.json();
  return res.status(200).json({ ok: true, meeting: Array.isArray(saved) && saved[0] ? saved[0] : row, calendarLink: gj.htmlLink });
}
