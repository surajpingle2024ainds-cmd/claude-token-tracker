// Background service worker — no active logic needed in v2.
// Storage is handled entirely by content.js via chrome.storage.local.
chrome.runtime.onInstalled.addListener(() => {
  console.log('Claude Token Tracker installed.');
});
