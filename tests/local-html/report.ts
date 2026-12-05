// Shared synthetic report from the browser component acceptance checks.
export const report = `<!doctype html><html><head>
<script>window.steps = [document.body ? 'misplaced head' : 'head'];</script>
<script defer src="./assets/deferred.js"></script></head>
<body onload="document.body.dataset.eventRan='yes'">
<h1>Static report</h1><div id="result"></div>
<button id="static-action" onclick="document.getElementById('handler-status').textContent = 'Authored click worked'">Authored action</button>
<p id="handler-status"></p>
<script defer>
  window.steps.push(document.getElementById('result') && !document.getElementById('later') ? 'body' : 'misplaced body');
  const button = document.createElement('button');
  const status = document.createElement('p');
  button.textContent = 'Count 0';
  status.textContent = button.textContent;
  function incrementCount() {
    button.textContent = 'Count 1';
    status.textContent = button.textContent;
  }
  button.setAttribute('onclick', 'incrementCount()');
  document.getElementById('result').append(button, status);
</script>
<script src="./assets/sequence.js"></script>
<select><script>window.steps.push(document.currentScript.parentNode.tagName === 'SELECT' ? 'select' : 'misplaced select');</script><option>One</option></select>
<p id="later" onclick="document.body.dataset.eventRan='yes'">Static paragraph</p>
<a id="forbidden" href="javascript:document.body.dataset.eventRan='yes'">Link</a>
<p id="order"></p><script type="application/json">{"data":1}</script>
<script type="module">
  import { label } from './assets/module-value.js';
  window.steps.push(label);
  document.getElementById('order').textContent = window.steps.join(', ');
</script></body></html>`;

export const reportScripts = {
  'assets/sequence.js': "window.steps.push('external');",
  'assets/deferred.js': "window.steps.push('deferred');",
  'assets/module-value.js': "export const label = 'module';",
};
