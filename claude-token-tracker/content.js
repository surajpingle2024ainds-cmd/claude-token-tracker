// ============================================================
// Claude Token Tracker v5 — Content Script
// Fix: broader DOM selectors to actually catch Claude responses
// ============================================================

(function () {
  'use strict';

  const PLAN_BUDGETS = {
    free:    90_000,
    pro:    450_000,
    max5x: 2_250_000,
    max20x:9_000_000,
  };

  function estimateTokens(text) {
    if (!text || !text.trim()) return 0;
    return Math.ceil(text.replace(/\s+/g, ' ').trim().length / 4);
  }

  function hashMsg(str) {
    const sample = str.trim().slice(0, 400);
    let h = 0x811c9dc5;
    for (let i = 0; i < sample.length; i++) {
      h ^= sample.charCodeAt(i);
      h = (Math.imul(h, 0x01000193)) >>> 0;
    }
    return h.toString(36);
  }

  let state = {
    plan: 'free',
    tokensUsed: 0,
    sessionStart: null,
    theme: 'dark',
  };

  let seenHashes     = new Set();
  let lastUrl        = '';
  let pendingAiHash  = null;
  let pendingAiStable = 0;

  function save() { chrome.storage.local.set({ ctt_v2: state }); }

  function load(cb) {
    chrome.storage.local.get('ctt_v2', (res) => {
      if (res.ctt_v2) state = { ...state, ...res.ctt_v2 };
      const now = Date.now();
      if (!state.sessionStart) {
        state.sessionStart = now; save();
      } else {
        const s = new Date(state.sessionStart), n = new Date(now);
        if (s.getDate()!==n.getDate()||s.getMonth()!==n.getMonth()||s.getFullYear()!==n.getFullYear()) {
          state.tokensUsed = 0; state.sessionStart = now; save();
        }
      }
      cb();
    });
  }

  // ── SELECTORS ────────────────────────────────────────────────
  // Claude.ai uses dynamic class names that change with builds.
  // Strategy: use multiple fallback selector approaches and pick
  // whichever finds elements. We identify human vs AI by structure.

  function findMessagePairs() {
    // CONFIRMED from live DOM debug on claude.ai:
    // [data-testid="user-message"] = 2  human messages  ✅
    // [class*="assistant"]         = 2  Claude responses ✅

    // Human messages — try testid first, then broader fallbacks
    let humanEls = [...document.querySelectorAll('[data-testid="user-message"]')];
    if (!humanEls.length) {
      humanEls = [...document.querySelectorAll('[data-message-author-role="user"], [class*="human"], [class*="Human"]')]
        .filter(el => (el.innerText||'').trim().length > 5);
    }

    // [class*="assistant"] can match nested elements — keep only outermost
    const allAsst = [...document.querySelectorAll('[class*="assistant"]')];
    let aiEls = allAsst.filter(el => {
      let p = el.parentElement;
      while (p && p !== document.body) {
        if ((p.className||'').toString().includes('assistant')) return false;
        p = p.parentElement;
      }
      // Must have meaningful text
      return (el.innerText||'').trim().length > 30;
    });

    // If filter too aggressive, fall back to all with substantial text
    if (!aiEls.length) {
      aiEls = allAsst.filter(el => (el.innerText||'').trim().length > 80);
    }

    return { humanEls, aiEls };
  }

  // ── STRUCTURED SCRAPE FOR SUMMARY ────────────────────────────
  function scrapeConversation() {
    const { humanEls, aiEls } = findMessagePairs();
    const messages = [];

    const all = [
      ...humanEls.map(el => ({ el, role: 'You' })),
      ...aiEls.map(el => ({ el, role: 'Claude' })),
    ].sort((a, b) => {
      const pos = a.el.compareDocumentPosition(b.el);
      return pos & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1;
    });

    all.forEach(({ el, role }) => {
      const text = (el.innerText || '').trim();
      if (text.length > 15) messages.push({ role, text });
    });

    // Fallback: if we still got nothing, grab ALL text blocks > 50 chars
    // and treat them as alternating human/claude
    if (messages.length === 0) {
      const allBlocks = [...document.querySelectorAll('p, li, pre, h1, h2, h3')]
        .map(el => (el.innerText||'').trim())
        .filter(t => t.length > 30);

      // Group into one big Claude block if we can't distinguish
      if (allBlocks.length) {
        messages.push({ role: 'Claude', text: allBlocks.join('\n') });
      }
    }

    return messages;
  }

  // ── SCROLL-SAFE TOKEN SCAN ───────────────────────────────────
  function scanWithStreamGuard() {
    const currentUrl = location.href;
    if (currentUrl !== lastUrl) {
      seenHashes.clear();
      lastUrl = currentUrl;
      pendingAiHash = null;
      pendingAiStable = 0;
    }

    const { humanEls, aiEls } = findMessagePairs();
    let newTokens = 0;

    humanEls.forEach(el => {
      const text = (el.innerText || '').trim();
      if (!text) return;
      const h = hashMsg('H:' + text);
      if (!seenHashes.has(h)) { seenHashes.add(h); newTokens += estimateTokens(text); }
    });

    // All AI except last = stable
    const stableAi = aiEls.slice(0, -1);
    const lastAi   = aiEls[aiEls.length - 1];

    stableAi.forEach(el => {
      const text = (el.innerText || '').trim();
      if (!text) return;
      const h = hashMsg('A:' + text);
      if (!seenHashes.has(h)) { seenHashes.add(h); newTokens += estimateTokens(text); }
      if (pendingAiHash === h) { pendingAiHash = null; pendingAiStable = 0; }
    });

    if (lastAi) {
      const text = (lastAi.innerText || '').trim();
      if (text) {
        const h = hashMsg('A:' + text);
        if (!seenHashes.has(h)) {
          if (h === pendingAiHash) {
            pendingAiStable++;
            if (pendingAiStable >= 2) {
              seenHashes.add(h);
              newTokens += estimateTokens(text);
              pendingAiHash = null; pendingAiStable = 0;
            }
          } else {
            pendingAiHash = h; pendingAiStable = 0;
          }
        }
      }
    }

    if (newTokens > 0) { state.tokensUsed += newTokens; save(); updateWidget(); }
  }

  function watchNavigation() {
    let prev = location.href;
    setInterval(() => {
      if (location.href !== prev) {
        prev = location.href;
        setTimeout(scanWithStreamGuard, 800);
        setTimeout(scanWithStreamGuard, 2500);
      }
    }, 500);
  }

  // ── SUMMARIZER ───────────────────────────────────────────
  function summarize(messages) {
    if (!messages.length) return null;

    const STOP = new Set([
      'the','a','an','is','are','was','were','be','been','being','have','has','had',
      'do','does','did','will','would','could','should','may','might','can','to','of',
      'in','on','at','by','for','with','about','as','into','and','or','but','if',
      'then','so','i','you','we','it','this','that','my','your','our','its','just',
      'also','not','no','yes','ok','okay','hi','hello','thanks','thank','let','get',
      'want','need','going','know','think','make','see','look','use','used','using',
      'here','there','what','when','where','how','why','which','who','all','been',
    ]);

    // ── Sentence splitter that respects .py .js .csv filenames
    const splitSentences = t => {
      // Don't split on .py .js .csv .txt .json etc — treat as filename
      // Protect filenames (.py .js etc) and version numbers (3.2, v2.0, llama3.2)
      const protected_ = t
        .replace(/\.(?:py|js|csv|txt|json|md|html|yaml|yml|docx|sh)\b/g, m => m.replace('.','<DOT>'))
        .replace(/(\d+)\.(\d+)/g, '$1<DOT>$2')   // version numbers like 3.2, 0.15
        .replace(/([a-zA-Z])(\.)([0-9])/g, '$1<DOT>$3'); // llama3.2 style
      const sents = protected_.match(/[^.!?\n]+[.!?\n]*/g) || [];
      return sents
        .map(s => s.replace(/<DOT>/g, '.').trim())
        .filter(s => s.length > 25);
    };

    const tokenize = t => t.toLowerCase()
      .replace(/[^a-z0-9\s]/g,'')
      .split(/\s+/)
      .filter(w => w.length > 3 && !STOP.has(w));

    // ── Keyword frequency across whole conversation
    const freq = {};
    messages.flatMap(m => tokenize(m.text)).forEach(w => { freq[w] = (freq[w]||0)+1; });

    const scoreS = (s, i) => {
      const ws = tokenize(s);
      if (!ws.length) return 0;
      const kw  = ws.reduce((a,w) => a+(freq[w]||0), 0) / ws.length;
      const pos = i === 0 ? 1.5 : i < 3 ? 1.2 : 1.0;
      const len = s.length > 60 && s.length < 300 ? 1.3 : 0.7;
      return kw * pos * len;
    };

    // ── Noise filters — sentences to always exclude from summary
    const NOISE_PATTERNS = [
      /^(claude responded|here\'s a|here is a|i\'ve|i have|let me|sure|okay|of course)/i,
      /^(what are you working|that\'s the full|what\'s next)/i,
      /comprehensive summary/i,
    ];
    const isNoise = s => NOISE_PATTERNS.some(p => p.test(s.trim()));

    // ── Code blocks
    const codeBlocks = [];
    messages.forEach(m => {
      (m.text.match(/```[\s\S]*?```/g)||[]).forEach(b => {
        const lang = b.match(/```(\w+)/)?.[1] || 'code';
        codeBlocks.push(`${lang} (${b.split('\n').length} lines)`);
      });
    });

    // ── Decision sentences (from Claude only, no noise)
    // Decision sentences: must be a proper sentence (verb + subject), not a table row or header
    const DECISION_W = ['decided','solution','fixed','resolved','implemented','switched',
      'chose','replaced','upgraded','migrated','changed','moved','dropped','added','removed'];
    const isTableRow = s => (s.match(/\t/g)||[]).length >= 1 || /✅|🔬/.test(s);
    const isSectionHeader = s => /^[🔍📚🎙🧠🔊🔑🏫🌐🔧⏳💻]/.test(s.trim()) || s.trim().endsWith(':');
    const decisionsSet = new Set();
    messages.filter(m => m.role==='Claude').forEach(m => {
      splitSentences(m.text).forEach(s => {
        if (!isNoise(s) && !isTableRow(s) && !isSectionHeader(s) && s.length > 40 && s.length < 220 && DECISION_W.some(w => s.toLowerCase().includes(w)))
          decisionsSet.add(s.trim());
      });
    });

    // ── Next steps (from all messages, no noise)
    const NEXT_W = ['next','todo','need to','pending','remaining','stage',
      'integrate','follow','resolve','deferred','phase'];
    const nextSet = new Set();
    messages.forEach(m => {
      splitSentences(m.text).forEach(s => {
        if (!isNoise(s) && !isTableRow(s) && !isSectionHeader(s) && s.length > 30 && s.length < 220 && NEXT_W.some(w => s.toLowerCase().includes(w)))
          nextSet.add(s.trim());
      });
    });

    // ── Topics
    const topics = Object.entries(freq)
      .filter(([w]) => w.length > 3)
      .sort((a,b) => b[1]-a[1])
      .slice(0,12).map(([w]) => w);

    // ── What user asked
    const userQs = messages
      .filter(m => m.role==='You')
      .map(m => splitSentences(m.text)[0] || m.text.slice(0,150))
      .filter(Boolean).slice(0,8);

    // ── Key points from Claude — top scored, no noise, no duplicates
    const keyPointsSet = new Set();
    const topPoints = messages
      .filter(m => m.role==='Claude')
      .flatMap(m => splitSentences(m.text.replace(/```[\s\S]*?```/g,'[code block]'))
        .map((s,i) => ({ s, score: scoreS(s,i) }))
      )
      .filter(x => !isNoise(x.s) && !isTableRow(x.s) && !isSectionHeader(x.s) && x.s.length > 40)
      .sort((a,b) => b.score-a.score)
      .reduce((acc, x) => {
        // Deduplicate: skip if very similar to already added
        const norm = x.s.toLowerCase().replace(/\s+/g,' ').slice(0,60);
        if (!keyPointsSet.has(norm)) { keyPointsSet.add(norm); acc.push(x.s); }
        return acc;
      }, [])
      .slice(0,7);

    // Remove from decisions/nextSteps anything already in topPoints
    const topPointNorms = new Set(topPoints.map(s => s.toLowerCase().slice(0,60)));
    const decisions = [...decisionsSet].filter(s => !topPointNorms.has(s.toLowerCase().slice(0,60))).slice(0,5);
    const nextSteps = [...nextSet].filter(s => !topPointNorms.has(s.toLowerCase().slice(0,60))).slice(0,5);

    return {
      msgCount:  messages.length,
      userTurns: messages.filter(m=>m.role==='You').length,
      topics, userQs, topPoints, decisions, nextSteps,
      codeBlocks: [...new Set(codeBlocks)].slice(0,6),
    };
  }

    function formatSummary(d) {
    const date = new Date().toLocaleDateString('en-IN',{
      day:'2-digit',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'
    });
    let o = '';
    o += `╔══════════════════════════════════════════════════════╗\n`;
    o += `  CLAUDE SESSION SUMMARY — ${date}\n`;
    o += `╚══════════════════════════════════════════════════════╝\n\n`;
    o += `📊 SESSION STATS\n`;
    o += `  Total messages : ${d.msgCount} (${d.userTurns} from me)\n`;
    o += `  Main topics    : ${d.topics.slice(0,8).join(', ')}\n\n`;
    if (d.userQs.length)    { o+=`❓ WHAT I ASKED ABOUT\n`;        d.userQs.forEach((q,i)=>   {o+=`  ${i+1}. ${q}\n`;}); o+='\n'; }
    if (d.topPoints.length) { o+=`💡 KEY POINTS FROM CLAUDE\n`;    d.topPoints.forEach((p,i)=> {o+=`  ${i+1}. ${p}\n`;}); o+='\n'; }
    if (d.decisions.length) { o+=`✅ DECISIONS / SOLUTIONS\n`;     d.decisions.forEach((x,i)=> {o+=`  ${i+1}. ${x}\n`;}); o+='\n'; }
    if (d.codeBlocks.length){ o+=`💻 CODE WRITTEN\n`;              d.codeBlocks.forEach((x,i)=>{o+=`  ${i+1}. ${x}\n`;}); o+='\n'; }
    if (d.nextSteps.length) { o+=`⏭ NEXT STEPS / PENDING\n`;      d.nextSteps.forEach((x,i)=> {o+=`  ${i+1}. ${x}\n`;}); o+='\n'; }
    o += `──────────────────────────────────────────────────────\n`;
    o += `[Context generated by Claude Token Tracker extension]\n`;
    o += `Paste this at the start of your next LLM conversation.\n`;
    return o;
  }

  // ── SUMMARY MODAL ─────────────────────────────────────────────
  function showSummaryModal(text) {
    document.getElementById('ctt-modal-overlay')?.remove();
    const dk = state.theme==='dark';
    const bg=dk?'#18182a':'#f8f8ff', bd=dk?'#32324e':'#d0d0e8';
    const cl=dk?'#dcdcf0':'#1e1e3a', mu=dk?'#5c5c8a':'#8888aa', ar=dk?'#13132a':'#ededfc';

    const ov = document.createElement('div');
    ov.id = 'ctt-modal-overlay';
    ov.style.cssText = 'position:fixed;inset:0;z-index:2147483646;background:rgba(0,0,0,0.55);display:flex;align-items:center;justify-content:center;backdrop-filter:blur(3px);';
    ov.innerHTML = `
      <div style="background:${bg};border:1px solid ${bd};border-radius:16px;width:640px;max-width:93vw;max-height:84vh;display:flex;flex-direction:column;box-shadow:0 24px 80px rgba(0,0,0,0.5);font-family:ui-sans-serif,system-ui,sans-serif;overflow:hidden;">
        <div style="display:flex;align-items:center;justify-content:space-between;padding:16px 20px;border-bottom:1px solid ${bd};">
          <div>
            <div style="font-size:15px;font-weight:700;color:#a78bfa;">📋 Session Summary</div>
            <div style="font-size:11px;color:${mu};margin-top:2px;">Ready to paste into ChatGPT, Gemini, or any LLM</div>
          </div>
          <button id="ctt-modal-x" style="background:transparent;border:1px solid ${bd};color:${mu};border-radius:8px;width:28px;height:28px;cursor:pointer;font-size:16px;line-height:1;">×</button>
        </div>
        <div style="padding:16px 20px;flex:1;overflow-y:auto;">
          <textarea id="ctt-summary-text" readonly style="width:100%;height:360px;background:${ar};border:1px solid ${bd};border-radius:10px;padding:14px;color:${cl};font-family:'Courier New',monospace;font-size:12px;line-height:1.6;resize:none;outline:none;white-space:pre;overflow-x:auto;">${text}</textarea>
        </div>
        <div style="padding:12px 20px 16px;border-top:1px solid ${bd};display:flex;gap:10px;justify-content:flex-end;">
          <button id="ctt-copy-btn" style="background:#7c3aed;color:#fff;border:none;border-radius:9px;padding:9px 22px;cursor:pointer;font-size:13px;font-weight:600;">📋 Copy Summary</button>
          <button id="ctt-close-btn" style="background:transparent;color:${mu};border:1px solid ${bd};border-radius:9px;padding:9px 18px;cursor:pointer;font-size:13px;">Close</button>
        </div>
      </div>`;

    document.body.appendChild(ov);
    document.getElementById('ctt-copy-btn').addEventListener('click', () => {
      navigator.clipboard.writeText(text).then(() => {
        const b = document.getElementById('ctt-copy-btn');
        b.textContent='✅ Copied!'; b.style.background='#16a34a';
        setTimeout(()=>{ b.textContent='📋 Copy Summary'; b.style.background='#7c3aed'; },2000);
      });
    });
    const close = () => ov.remove();
    document.getElementById('ctt-modal-x').addEventListener('click', close);
    document.getElementById('ctt-close-btn').addEventListener('click', close);
    ov.addEventListener('click', e => { if(e.target===ov) close(); });
  }

  function generateAndShowSummary() {
    const btn = document.getElementById('ctt-summary-btn');
    if (btn) { btn.textContent='⏳ Reading chat...'; btn.disabled=true; }
    setTimeout(() => {
      try {
        const msgs = scrapeConversation();

        // Debug: show what we found
        console.log('[CTT] Messages found:', msgs.length, msgs.map(m=>({role:m.role, len:m.text.length})));

        if (!msgs.length) {
          alert('No conversation found.\n\nTip: Make sure you\'re on an active chat page, not the home screen.');
          return;
        }
        const data = summarize(msgs);
        showSummaryModal(formatSummary(data));
      } catch(e) {
        console.error('[CTT] Summarizer error:', e);
        alert('Error generating summary. Check console for details.');
      } finally {
        if (btn) { btn.textContent='📋 Get Summary'; btn.disabled=false; }
      }
    }, 150);
  }

  // ── WIDGET ───────────────────────────────────────────────────
  let widgetEl = null;

  function createWidget() {
    if (document.getElementById('ctt-widget')) return;
    widgetEl = document.createElement('div');
    widgetEl.id = 'ctt-widget';
    widgetEl.setAttribute('data-theme', state.theme);
    widgetEl.innerHTML = `
      <div id="ctt-header">
        <span id="ctt-title">⬡ Token Tracker</span>
        <div id="ctt-actions">
          <button id="ctt-theme-btn" title="Toggle light/dark">☀</button>
          <button id="ctt-min-btn" title="Minimize">─</button>
        </div>
      </div>
      <div id="ctt-body">
        <div id="ctt-plan-row">
          <span class="ctt-lbl">Plan</span>
          <select id="ctt-plan">
            <option value="free">Free</option>
            <option value="pro">Pro</option>
            <option value="max5x">Max 5x</option>
            <option value="max20x">Max 20x</option>
          </select>
        </div>
        <div id="ctt-bar-wrap">
          <div id="ctt-bar"><div id="ctt-fill"></div></div>
          <span id="ctt-pct">0%</span>
        </div>
        <div id="ctt-grid">
          <div class="ctt-cell"><span class="ctt-lbl">Used</span><span id="ctt-used" class="ctt-val">0</span></div>
          <div class="ctt-cell"><span class="ctt-lbl">Remaining</span><span id="ctt-rem" class="ctt-val">—</span></div>
          <div class="ctt-cell"><span class="ctt-lbl">Budget</span><span id="ctt-budget" class="ctt-val">—</span></div>
          <div class="ctt-cell"><span class="ctt-lbl">Session</span><span id="ctt-session" class="ctt-val">—</span></div>
        </div>
        <div id="ctt-warn"></div>
        <button id="ctt-summary-btn">📋 Get Summary</button>
        <div id="ctt-note">≈ estimated · scroll-safe · no API calls</div>
      </div>`;

    document.body.appendChild(widgetEl);
    makeDraggable(widgetEl);

    document.getElementById('ctt-plan').value = state.plan;
    document.getElementById('ctt-plan').addEventListener('change', e => {
      state.plan=e.target.value; save(); updateWidget();
    });
    document.getElementById('ctt-theme-btn').addEventListener('click', () => {
      state.theme = state.theme==='dark'?'light':'dark';
      widgetEl.setAttribute('data-theme', state.theme);
      document.getElementById('ctt-theme-btn').textContent = state.theme==='dark'?'☀':'🌙';
      save();
    });
    let minimized = false;
    document.getElementById('ctt-min-btn').addEventListener('click', () => {
      minimized=!minimized;
      document.getElementById('ctt-body').style.display=minimized?'none':'';
      document.getElementById('ctt-min-btn').textContent=minimized?'＋':'─';
    });
    document.getElementById('ctt-summary-btn').addEventListener('click', generateAndShowSummary);
  }

  const fmt     = n => n>=1e6?(n/1e6).toFixed(1)+'M':n>=1000?(n/1000).toFixed(1)+'K':String(n);
  const fmtTime = ms => `${Math.floor(ms/3600000)}h ${Math.floor((ms%3600000)/60000)}m`;
  const setText = (id,v) => { const e=document.getElementById(id); if(e) e.textContent=v; };

  function updateWidget() {
    if (!widgetEl) return;
    const budget=PLAN_BUDGETS[state.plan]||90000, used=state.tokensUsed;
    const pct=Math.min(100,Math.round(used/budget*100));
    const fill=document.getElementById('ctt-fill');
    if (fill) { fill.style.width=pct+'%'; fill.dataset.level=pct>=90?'danger':pct>=65?'warn':'ok'; }
    setText('ctt-pct',pct+'%'); setText('ctt-used',fmt(used));
    setText('ctt-rem',fmt(Math.max(0,budget-used))); setText('ctt-budget',fmt(budget));
    setText('ctt-session',fmtTime(state.sessionStart?Date.now()-state.sessionStart:0));
    const p=document.getElementById('ctt-plan'); if(p) p.value=state.plan;
    const w=document.getElementById('ctt-warn');
    if (w) {
      if (pct>=90)      { w.textContent='⚠️ ~90% used — Claude may throttle soon'; w.dataset.level='danger'; w.style.display=''; }
      else if (pct>=65) { w.textContent='⚡ Over 65% used — approaching limit';    w.dataset.level='warn';   w.style.display=''; }
      else              { w.style.display='none'; }
    }
  }

  function makeDraggable(el) {
    const hdr=el.querySelector('#ctt-header');
    let ox=0,oy=0,sl=0,st=0;
    hdr.addEventListener('mousedown', e => {
      if (['BUTTON','SELECT','OPTION'].includes(e.target.tagName)) return;
      ox=e.clientX;oy=e.clientY;sl=el.offsetLeft;st=el.offsetTop;
      const mv=e=>{el.style.right='auto';el.style.bottom='auto';el.style.left=Math.max(0,sl+e.clientX-ox)+'px';el.style.top=Math.max(0,st+e.clientY-oy)+'px';};
      const up=()=>{document.removeEventListener('mousemove',mv);document.removeEventListener('mouseup',up);};
      document.addEventListener('mousemove',mv); document.addEventListener('mouseup',up); e.preventDefault();
    });
  }

  function startObserver() {
    let t=null;
    new MutationObserver(()=>{ clearTimeout(t); t=setTimeout(scanWithStreamGuard,400); })
      .observe(document.body,{childList:true,subtree:true,characterData:true});
  }

  function boot() {
    load(() => {
      createWidget(); updateWidget(); startObserver(); watchNavigation();
      setTimeout(scanWithStreamGuard,1500);
      setTimeout(scanWithStreamGuard,3500);
      setInterval(scanWithStreamGuard,3000);
      setInterval(updateWidget,60_000);
    });
  }

  if (document.readyState==='loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();

})();
