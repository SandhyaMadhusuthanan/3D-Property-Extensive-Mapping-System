/* Instant offline app assistant. No model, no loading. Add new answers to KB: [title, keywords, answer] */
(function () {
  const KB = [
    ['Add my sale deed', 'sale deed|saledeed|agreement|upload|attach|add document|add my|patta|encumbrance|ec |tax receipt|survey record|ownership certificate|submit document',
`To add your sale deed:
1. Log in as Property Owner or Joint Owner (officials can't upload).
2. Open Dashboard and find "My Documents — secure upload".
3. Document type: Property document.
4. Choose your property.
5. Category: Sale Deed.
6. Reference no. is optional.
7. Choose a PDF, PNG, JPG, WEBP or GIF file (max 8 MB).
8. Click "Upload securely".

The status shows Pending until a government official verifies it. You can also open the property and use "Upload & link to ULPIN" under Digital Documents.
No property in the list? Your account isn't linked to one, so you can only upload personal documents.
This category is for a sale deed; the app has no separate "sale agreement" category.`],
    ['Check document status', 'status|pending|verif|reject|approved',
`Open the property (or Dashboard → My Documents). Each document shows Pending, Verified or Rejected, with any official remarks. Only government officials can verify or reject.`],
    ['Replace or delete a document', 'replace|delete|remove|locked|unlock|wrong file|change file',
`Use "Replace" or "Delete" on the document card. Downloading a property document locks it, and only an official can unlock it. Verified documents can only be changed by an official. A replaced file goes back to Pending.`],
    ['Download or preview a document', 'download document|preview|view document|see document',
`On the document card choose "Preview" or "Download original". Note: downloading a property document locks it; preview does not.`],
    ['Login or sign up', 'login|log in|sign in|signin|sign up|signup|register|account|password|otp',
`Use "Log in" if you have an account, or "Sign up" to create one, then verify the 6-digit email OTP. Demo logins: GO12345 / demo@1234 (official), OWN100512 / owner@1234 (owner), OWNJT4412 / joint@1234 (joint owner). Accounts made by Sign up are saved only in this browser.`],
    ['Ownership transfer or correction', 'transfer|sell|correction|wrong detail|mistake|certified copy|request',
`Open the property, click "Submit Property Request", pick the type (Access to records, Ownership transfer, Correction of details, or Certified copy), add the reason and send it to the Revenue Department.`],
    ['Find my plot', 'find|my plot|where is my|navigat|direction',
`Open "Find My Plot" in the sidebar, pick your property to highlight it, then use "Start outdoor navigation" for GPS directions.`],
    ['Area report', 'report|pdf|word',
`Open "Area Report", click a Salem area, then Download → PDF or Word. An OTP is required each time (simulated in this prototype).`],
    ['View 3D model', '3d|model|floor|unit|parking|360',
`Open a building, shop or house and click "View 3D Model" or "Floor-by-Floor Breakdown". Drag to rotate; scroll or pinch to zoom.`],
    ['What is ULPIN?', 'ulpin|what is this|about|this app|purpose',
`ULPIN means Unique Land Parcel Identification Number. This app is a 3D property mapping prototype showing ownership, tenancy, lease and building records, including separate IDs for floors, units and parking.`],
    ['Land price', 'price|rate|value|cost|projection|guideline',
`Open a plot and click "Land Price & 10-Year Projection". These are indicative estimates, not a valuation certificate.`],
    ['DigiLocker', 'digilocker|digi locker|aadhaar|aadhar',
`Open "DigiLocker & Profile" in the sidebar and click Connect. It is a demo simulation, so it doesn't contact the real DigiLocker.`],
    ['History and notifications', 'history|notification|alert|inbox|who changed|log',
`Use "Notifications" or "Update History" in the sidebar. A property's own history is visible to its owners and government officials.`],
    ['Property categories and map', 'map|satellite|apartment|house|shop|complex|new land|layout|joint|vacant|sold',
`Use the sidebar: Overview Map, New Lands, Joint Ownership, Apartments, Individual Houses, Shops or Complexes. Click any item to open its record. Citizens see full details only for their own property.`],
    ['My properties', 'my propert|my house|my land|my home',
`Open "My Properties" in the sidebar to see everything registered to your profile.`]
  ];
  const norm = s => ' ' + s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim() + ' ';
  function answer(q) {
    const t = norm(q);
    if (/^ (hi|hello|hey|vanakkam)( there)? $/.test(t)) return 'Hello! Ask me anything about this app.';
    if (/^ (thanks|thank you|ok|okay)( so much)? $/.test(t)) return "You're welcome!";
    let best = null, top = 0;
    KB.forEach(e => {
      const score = e[1].split('|').reduce((n, k) => n + (t.includes(' ' + k.trim()) ? k.trim().length : 0), 0);
      if (score > top) { top = score; best = e; }
    });
    return best ? best[2] : "I don't have an answer for that yet. I can help with: " + KB.map(e => e[0]).join(', ') + '.';
  }
  if (typeof module !== 'undefined') { module.exports = answer; return; }

  const css = document.createElement('style');
  css.textContent = `#ua-btn{position:fixed;right:18px;bottom:18px;z-index:9000;border:0;border-radius:30px;padding:13px 18px;background:#2c3452;color:#fff;font-weight:700;cursor:pointer}
#ua{position:fixed;right:18px;bottom:78px;z-index:9001;width:min(400px,calc(100vw - 36px));height:min(600px,75vh);display:none;flex-direction:column;background:#fff;color:#222a44;border:1px solid #dde1ec;border-radius:16px;overflow:hidden;box-shadow:0 18px 50px rgba(30,40,70,.3)}
#ua.open{display:flex}#ua header{display:flex;gap:8px;align-items:center;padding:12px;background:#2c3452;color:#fff}#ua header b{flex:1}
#ua button{font:inherit;cursor:pointer}#ua header button,#ua form button{background:#fff;color:#222a44;border:1px solid #cfd4e2;border-radius:10px;padding:8px 13px}
#ua-log{flex:1;overflow:auto;padding:14px}#ua-log div{white-space:pre-line;padding:10px 13px;border-radius:12px;margin-bottom:10px;background:#f0f2fa;width:fit-content;max-width:90%;line-height:1.5;font-size:14px}
#ua-log div.me{margin-left:auto;background:#8f97f5;color:#fff}#ua form{display:flex;gap:8px;padding:10px;border-top:1px solid #e6e9f2}
#ua input{flex:1;min-width:0;border:1px solid #cfd4e2;border-radius:10px;padding:10px;font:inherit;font-size:14px}`;
  document.head.appendChild(css);
  document.body.insertAdjacentHTML('beforeend', `<button id="ua-btn" type="button">💬 AI Assistant</button>
<div id="ua" role="dialog" aria-label="AI Assistant"><header><b>Offline AI Assistant</b><button type="button" id="ua-voice">🔊</button><button type="button" id="ua-clear">Clear</button><button type="button" id="ua-x" aria-label="Close">✕</button></header>
<div id="ua-log" aria-live="polite"></div><form><input aria-label="Your question" placeholder="Ask about this app..." autocomplete="off"><button type="button" id="ua-mic" aria-label="Ask by voice" title="Ask by voice">🎤</button><button>Send</button></form></div>`);
  const box = document.getElementById('ua'), log = document.getElementById('ua-log'), input = box.querySelector('input');
  const tts = window.speechSynthesis, voiceBtn = document.getElementById('ua-voice');
  let voiceOn = false, rec = null;
  const hush = () => { if (tts) tts.cancel(); };
  const stopAll = () => { hush(); if (rec) rec.abort(); };
  const speak = (text, spoken) => {
    if (!tts || !(voiceOn || spoken)) return;
    hush();
    // one line at a time: some browsers cut off long speech
    text.replace(/→/g, ', then ').split('\n').filter(Boolean).forEach(line => {
      const u = new SpeechSynthesisUtterance(line); u.lang = 'en-IN'; tts.speak(u);
    });
  };
  const paint = () => { voiceBtn.textContent = voiceOn ? '🔊' : '🔇'; voiceBtn.setAttribute('aria-label', voiceOn ? 'Turn voice off' : 'Turn voice on'); };
  voiceBtn.onclick = () => { voiceOn = !voiceOn; if (!voiceOn) hush(); paint(); };
  if (!tts) voiceBtn.style.display = 'none';
  paint();
  const say = (text, me) => {
    const d = document.createElement('div'); d.textContent = text; if (me) d.className = 'me';
    log.appendChild(d); log.scrollTop = me ? log.scrollHeight : d.offsetTop - log.offsetTop;
  };
  const reset = () => { log.textContent = ''; say('Hello! Ask me anything about this app.'); };
  document.getElementById('ua-btn').onclick = () => { box.classList.toggle('open'); if (box.classList.contains('open')) input.focus(); else stopAll(); };
  document.getElementById('ua-x').onclick = () => { box.classList.remove('open'); stopAll(); };
  document.getElementById('ua-clear').onclick = () => { stopAll(); reset(); };
  const ask = (q, spoken) => {
    hush();
    say(q, true); const a = answer(q); say(a); speak(a, spoken);
  };
  box.querySelector('form').onsubmit = e => {
    e.preventDefault();
    const q = input.value.trim(); if (!q) return;
    input.value = ''; ask(q);
  };

  // Voice questions: click the mic, speak, and the reply is read aloud
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  const mic = document.getElementById('ua-mic');
  const idle = () => { rec = null; mic.textContent = '🎤'; input.placeholder = 'Ask about this app...'; };
  mic.onclick = () => {
    if (!Recognition) return say('Voice questions are not supported in this browser. Try Chrome or Edge, or type your question.');
    if (rec) return rec.stop();
    hush();
    const r = new Recognition(); r.lang = 'en-IN';
    r.onresult = e => { if (rec === r) ask(e.results[0][0].transcript, true); };
    r.onerror = e => {
      if (e.error === 'aborted') return;
      say(e.error === 'not-allowed' ? 'Please allow microphone access in your browser, then click the mic again.'
        : e.error === 'network' ? 'Voice recognition needs an internet connection. You can type your question instead.'
        : "I couldn't hear that. Click the mic and try again.");
    };
    r.onend = () => { if (rec === r) idle(); };
    try { r.start(); rec = r; mic.textContent = '⏹'; input.placeholder = 'Listening...'; }
    catch (err) { idle(); }
  };
  reset();

  // Hide the assistant while the login / sign-up screen is showing
  const login = document.getElementById('login-screen'), btn = document.getElementById('ua-btn');
  let hidden = false;
  const sync = () => {
    const onLogin = !!login && login.getClientRects().length > 0;
    btn.style.display = onLogin ? 'none' : '';
    if (onLogin && !hidden) { box.classList.remove('open'); stopAll(); reset(); }
    hidden = onLogin;
  };
  sync(); setInterval(sync, 300);
})();
