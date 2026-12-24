const KEY = 'tinka/appearance';
const system = matchMedia('(prefers-color-scheme: dark)');
const CHOICES = [['system', 'System'], ['light', 'Light'], ['dark', 'Dark']];
let preference = 'light';
try { const value = localStorage.getItem(KEY); if (['system','light','dark'].includes(value)) preference = value; } catch {}
const params = new URLSearchParams(location.search);
const overviewAppearance = params.has('overview') ? params.get('appearance') : null;
if (overviewAppearance === 'light' || overviewAppearance === 'dark') preference = overviewAppearance;
function apply() {
  document.documentElement.dataset.appearance = preference === 'system' ? (system.matches ? 'dark' : 'light') : preference;
}
apply();
system.addEventListener('change', () => { if (preference === 'system') apply(); });
function choose(value) {
  if (!CHOICES.some(([choice]) => choice === value)) return;
  preference = value;
  try { localStorage.setItem(KEY, preference); } catch {}
  apply();
  // The board's and an opened Tinka's Inspector each carry one; keep them in step.
  document.querySelectorAll('[data-appearance-set]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.appearanceSet === preference)));
}
// The boards' Inspectors and the menu under Home's project name carry the same control.
export function mountAppearance(host) {
  if (!host) return;
  const wrap = document.createElement('div');
  wrap.className = 'appearance-control appearance-segmented';
  wrap.innerHTML = `<span class="appearance-label" aria-hidden="true">Appearance</span><div class="tk-seg" role="group" aria-label="Appearance">${CHOICES.map(([value, name]) => `<button type="button" data-appearance-set="${value}" aria-pressed="${value === preference}">${name}</button>`).join('')}</div>`;
  wrap.addEventListener('click', event => { const button = event.target.closest('[data-appearance-set]'); if (button) choose(button.dataset.appearanceSet); });
  host.append(wrap);
}
