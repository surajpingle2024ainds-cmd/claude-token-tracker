// ============================================================
// CTT DOM Debugger — paste this in DevTools console on claude.ai
// It will print exactly what selectors find message elements
// ============================================================

(function() {
  const results = {};

  const tests = {
    'data-testid=user-message':      '[data-testid="user-message"]',
    'data-testid=assistant-message': '[data-testid="assistant-message"]',
    'data-message-author-role=user': '[data-message-author-role="user"]',
    'data-message-author-role=asst': '[data-message-author-role="assistant"]',
    'font-user-message':             '.font-user-message',
    'font-claude-message':           '.font-claude-message',
    'human-turn':                    '[class*="human-turn"]',
    'assistant-turn':                '[class*="assistant-turn"]',
    'HumanTurn':                     '[class*="HumanTurn"]',
    'AssistantTurn':                 '[class*="AssistantTurn"]',
    'humanMessage':                  '[class*="humanMessage"]',
    'assistantMessage':              '[class*="assistantMessage"]',
    'ConversationTurn':              '[class*="ConversationTurn"]',
    'userMessage':                   '[class*="userMessage"]',
    'prose':                         '.prose',
    'message-content':               '[class*="message-content"]',
    'MessageContent':                '[class*="MessageContent"]',
  };

  console.group('🔍 CTT DOM Debugger');
  Object.entries(tests).forEach(([name, sel]) => {
    const els = document.querySelectorAll(sel);
    const count = els.length;
    if (count > 0) {
      console.log(`✅ [${count}] ${name} → ${sel}`);
      // Show first element's class
      const firstClass = els[0].className?.toString().slice(0,80) || '(no class)';
      console.log(`   └─ first el class: "${firstClass}"`);
      // Show text preview
      const text = (els[0].innerText||'').trim().slice(0,60);
      console.log(`   └─ text preview: "${text}"`);
    } else {
      console.log(`❌ [0] ${name}`);
    }
  });

  // Also dump the main content area structure
  console.group('📐 Main content structure');
  const main = document.querySelector('main') || document.body;
  const walker = (el, depth=0) => {
    if (depth > 4) return;
    const cls = el.className?.toString().slice(0,60) || '';
    const tag = el.tagName;
    const txt = (el.childElementCount === 0 && el.innerText) ? ` | "${el.innerText.trim().slice(0,30)}"` : '';
    if (cls || txt) console.log(' '.repeat(depth*2) + `<${tag}> ${cls}${txt}`);
    [...el.children].slice(0,5).forEach(c => walker(c, depth+1));
  };
  walker(main);
  console.groupEnd();
  console.groupEnd();
})();
