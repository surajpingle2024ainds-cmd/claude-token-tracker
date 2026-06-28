const BUDGETS = { free:90000, pro:450000, max5x:2250000, max20x:9000000 };
const LABELS  = { free:'Free', pro:'Pro', max5x:'Max 5x', max20x:'Max 20x' };
const fmt = n => n>=1e6?(n/1e6).toFixed(1)+'M':n>=1000?(n/1000).toFixed(1)+'K':String(n);

chrome.storage.local.get('ctt_v2', res => {
  const s = res.ctt_v2 || { plan:'free', tokensUsed:0 };
  const budget = BUDGETS[s.plan]||90000;
  const used   = s.tokensUsed||0;
  const pct    = Math.min(100, Math.round(used/budget*100));

  document.getElementById('fill').style.width = pct+'%';
  document.getElementById('pct').textContent  = pct+'%';
  document.getElementById('used').textContent = fmt(used);
  document.getElementById('rem').textContent  = fmt(Math.max(0,budget-used));
  document.getElementById('plan').textContent = LABELS[s.plan]||'Free';
});

document.getElementById('go').addEventListener('click', () =>
  chrome.tabs.create({ url:'https://claude.ai' })
);
