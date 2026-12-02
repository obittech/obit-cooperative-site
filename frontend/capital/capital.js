import { sampleNetwork } from './network.mjs';

const element = id => document.getElementById(id);
const workspace = element('workspace');
const signIn = element('sign-in');
const feedback = element('feedback');
const form = element('interest-form');
const path = '/api/me/capital-readiness';
const programmeButtons = [...document.querySelectorAll('[data-programme]')];
const requestUrl = new URL(window.location.href);
let inviteCode = requestUrl.searchParams.get('ref');
let dashboard;
let preferences = new Set();
let busy = false;

if (inviteCode) {
  const loginUrl = new URL(element('sign-in-link').href);
  if (/^[a-f0-9]{32}$/.test(inviteCode)) {
    element('incoming-invite').hidden = false;
    loginUrl.searchParams.set('capital_ref', inviteCode);
    element('sign-in-link').href = loginUrl.href;
  } else {
    inviteCode = null;
    feedback.textContent = 'This invitation link is invalid. You can still sign in directly.';
  }
}

function render() {
  const registered = dashboard.interest_status === 'REGISTERED';
  const available = dashboard.enabled && registered;
  element('interest-status').textContent = registered ? 'Registered'
    : dashboard.interest_status === 'WITHDRAWN' ? 'Withdrawn'
    : dashboard.enabled ? 'Open for interest' : 'Interest register closed';
  form.hidden = registered || !dashboard.enabled;
  element('withdraw').hidden = !registered;
  element('remove-invite').hidden = !inviteCode;
  element('create-invite').hidden = !available || Boolean(dashboard.invite_code);
  element('share-tools').hidden = !available || !dashboard.invite_code;
  element('invite-description').textContent = available ? 'Share your link with other active members.'
    : dashboard.enabled ? 'Register your interest to create an invitation link.' : 'New invitations are paused.';
  if (dashboard.invite_code) {
    const link = new URL('/capital/', window.location.origin);
    link.searchParams.set('ref', dashboard.invite_code);
    element('invite-link').value = link.href;
  } else {
    element('invite-link').value = '';
  }
  for (const button of programmeButtons) {
    const selected = preferences.has(button.dataset.programme);
    button.disabled = busy || (!available && !selected);
    button.setAttribute('aria-pressed', String(selected));
    button.textContent = selected ? 'Remove interest' : 'Register interest';
  }
}

function showLevels(levels) {
  const counts = new Map(levels.map(level => [level.depth, level.total]));
  const rows = ['Direct invitations', 'Second level', 'Third level'].map((label, i) => {
    const row = document.createElement('div');
    const term = document.createElement('dt');
    const count = document.createElement('dd');
    term.textContent = label;
    count.textContent = String(counts.get(i + 1) ?? 0);
    row.append(term, count);
    return row;
  });
  element('network-levels').replaceChildren(...rows);
}

async function refresh(token) {
  const [member, network, programmes] = await Promise.all([
    OBIT.get(path, { token }),
    OBIT.get(path + '/network', { token }),
    OBIT.get(path + '/programmes', { token }),
  ]);
  dashboard = member;
  preferences = new Set(programmes.preferences);
  render();
  showLevels(network.levels);
  signIn.hidden = true;
  workspace.hidden = false;
}

async function applyChange(button, operation, message) {
  const token = OBIT.getSession('member');
  if (busy || !token) return;
  busy = true;
  button.disabled = true;
  feedback.textContent = '';
  try {
    await operation(token);
    try {
      await refresh(token);
      feedback.textContent = message;
    } catch {
      feedback.textContent = 'Change saved. Reload the page to see the current status.';
    }
  } catch (error) {
    feedback.textContent = error.message;
  } finally {
    busy = false;
    button.disabled = false;
    render();
  }
}

form.addEventListener('submit', event => {
  event.preventDefault();
  void applyChange(form.querySelector('button'), async token => {
    await OBIT.post(path + '/interest', {
      notice_version: dashboard.notice_version, invite_code: inviteCode || undefined,
    }, { token });
    form.reset();
  }, 'Your interest is registered.');
});

element('remove-invite').addEventListener('click', () => {
  inviteCode = null;
  requestUrl.searchParams.delete('ref');
  history.replaceState(null, '', requestUrl.pathname + requestUrl.search + location.hash);
  element('remove-invite').hidden = true;
  feedback.textContent = 'You can now register interest without an invitation.';
});

element('withdraw').addEventListener('click', event => {
  void applyChange(event.currentTarget, token => OBIT.patch(path + '/interest/withdraw', {}, { token }),
    'Your interest and programme preferences were withdrawn.');
});

element('create-invite').addEventListener('click', event => {
  void applyChange(event.currentTarget, token => OBIT.post(path + '/invite', {}, { token }), 'Your link is ready.');
});

element('copy-invite').addEventListener('click', async () => {
  const input = element('invite-link');
  try {
    await navigator.clipboard.writeText(input.value);
    feedback.textContent = 'Invitation link copied.';
  } catch {
    input.select();
    feedback.textContent = 'Copy the selected link.';
  }
});

if (navigator.share) {
  element('share-invite').hidden = false;
  element('share-invite').addEventListener('click', async () => {
    try {
      await navigator.share({ title: 'Obit Cooperative Capital Readiness', url: element('invite-link').value });
    } catch (error) {
      if (error.name !== 'AbortError') feedback.textContent = 'Sharing failed. Use Copy link instead.';
    }
  });
}

for (const button of programmeButtons) {
  button.addEventListener('click', () => {
    const programme = button.dataset.programme;
    const selected = !preferences.has(programme);
    void applyChange(button, token => OBIT.patch(path + '/programmes/' + programme, { selected }, { token }),
      selected ? 'Programme interest saved.' : 'Programme interest removed.');
  });
}

function renderSample() {
  const sample = sampleNetwork(element('network-model').value);
  element('model-description').textContent = sample.description;
  const rows = sample.levels.map(group => {
    const item = document.createElement('li');
    item.textContent = group.join(', ');
    return item;
  });
  element('model-rows').replaceChildren(...rows);
}

element('network-model').addEventListener('change', renderSample);
renderSample();

const memberToken = OBIT.getSession('member');
if (memberToken) {
  signIn.hidden = true;
  feedback.textContent = 'Loading your workspace…';
  refresh(memberToken).then(() => {
    feedback.textContent = inviteCode && !dashboard.interest_status
      ? 'You opened a member invitation. If you register, the Cooperative will record who invited you.' : '';
  }).catch(error => {
    if (error.status === 401) OBIT.clearSession('member');
    signIn.hidden = false;
    feedback.textContent = error.status === 403 ? 'This product requires active membership.'
      : error.status === 401 ? 'Your session has expired. Please sign in again.'
      : 'The workspace could not load. Refresh the page to try again.';
  });
}
