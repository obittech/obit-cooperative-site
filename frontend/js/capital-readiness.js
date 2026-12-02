const capitalSection = document.getElementById('capital-readiness');
const capitalAdminRefresh = document.getElementById('capitalRefresh');
const capitalPath = '/api/me/capital-readiness';
const capitalReferral = new URLSearchParams(window.location.search).get('capital_ref');
let capitalNoticeVersion;

function showCapitalInvite(code) {
  const link = new URL('portal.html', window.location.href);
  link.searchParams.set('capital_ref', code);
  link.hash = 'capital-readiness';
  document.getElementById('capitalInviteLink').value = link.href;
  document.getElementById('capitalInviteLinkField').hidden = false;
  document.getElementById('capitalCopy').hidden = false;
  document.getElementById('capitalInvite').hidden = true;
}

async function loadCapitalReadiness() {
  const token = OBIT.getSession('member');
  if (!token || !capitalSection) return;
  const status = document.getElementById('capitalStatus');
  try {
    const data = await OBIT.get(capitalPath, { token });
    if (token !== OBIT.getSession('member')) return;
    capitalSection.hidden = !data.enabled && !data.interest_status && !capitalReferral;
    capitalNoticeVersion = data.notice_version;
    const registered = data.interest_status === 'REGISTERED';
    document.getElementById('capitalInterestForm').hidden = !data.enabled || registered;
    document.getElementById('capitalWithdraw').hidden = !registered;
    document.getElementById('capitalInvitePanel').hidden = !data.enabled;
    document.getElementById('capitalInviteNotice').hidden = !capitalReferral;
    document.getElementById('capitalReferralCount').textContent = `Member interests registered from your link: ${data.referred_members}.`;
    document.getElementById('capitalInviteLink').value = '';
    document.getElementById('capitalInviteLinkField').hidden = true;
    document.getElementById('capitalCopy').hidden = true;
    document.getElementById('capitalInvite').hidden = false;
    if (data.invite_code) showCapitalInvite(data.invite_code);
    status.textContent = registered ? 'Your interest is registered.'
      : !data.enabled ? 'The interest register is currently closed.'
      : data.interest_status === 'WITHDRAWN' ? 'You withdrew your interest.' : '';
    if (capitalReferral) capitalSection.scrollIntoView();
  } catch {
    if (capitalReferral && token === OBIT.getSession('member')) {
      capitalSection.hidden = false;
      status.textContent = 'The interest register could not be loaded. Please refresh to try again.';
    }
  }
}

if (capitalSection) {
  const form = document.getElementById('capitalInterestForm');
  const status = document.getElementById('capitalStatus');

  async function updateCapital(button, operation) {
    const token = OBIT.getSession('member');
    if (!token) return;
    button.disabled = true;
    try {
      await operation(token);
    } catch (error) {
      status.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    void updateCapital(form.querySelector('button'), async (token) => {
      await OBIT.post(capitalPath + '/interest', {
        notice_version: capitalNoticeVersion,
        invite_code: capitalReferral || undefined,
      }, { token });
      form.reset();
      await loadCapitalReadiness();
    });
  });

  document.getElementById('capitalWithdraw').addEventListener('click', (event) => {
    void updateCapital(event.currentTarget, async (token) => {
      await OBIT.patch(capitalPath + '/interest/withdraw', {}, { token });
      await loadCapitalReadiness();
    });
  });

  document.getElementById('capitalInvite').addEventListener('click', (event) => {
    void updateCapital(event.currentTarget, async (token) => {
      const invite = await OBIT.post(capitalPath + '/invite', {}, { token });
      if (token === OBIT.getSession('member')) showCapitalInvite(invite.code);
    });
  });

  document.getElementById('capitalCopy').addEventListener('click', async () => {
    const input = document.getElementById('capitalInviteLink');
    try {
      await navigator.clipboard.writeText(input.value);
      status.textContent = 'Invitation link copied.';
    } catch {
      input.select();
      status.textContent = 'Copy the selected invitation link.';
    }
  });
}

if (capitalAdminRefresh) {
  capitalAdminRefresh.addEventListener('click', async () => {
    const token = OBIT.getSession('staff');
    if (!token) return;
    const status = document.getElementById('capitalAdminStatus');
    const rows = document.getElementById('capitalAdminRows');
    capitalAdminRefresh.disabled = true;
    rows.replaceChildren();
    status.textContent = 'Loading interest register…';
    try {
      const result = await OBIT.get('/api/admin/capital-readiness', { token });
      if (token !== OBIT.getSession('staff')) return;
      status.textContent = `Member access ${result.enabled ? 'open' : 'closed'}. ${result.totals.REGISTERED || 0} registered and ${result.totals.WITHDRAWN || 0} withdrawn.`;
      for (const record of result.recent) {
        const row = rows.insertRow();
        const date = new Date(Number(record.updated_ms)).toLocaleString('en-NG', { timeZone: 'Africa/Lagos' });
        for (const value of [record.member_code, record.referrer_code || 'Direct', record.status === 'REGISTERED' ? 'Registered' : 'Withdrawn', date]) {
          row.insertCell().textContent = value;
        }
      }
    } catch (error) {
      if (token === OBIT.getSession('staff')) status.textContent = error.message;
    } finally {
      capitalAdminRefresh.disabled = false;
    }
  });
}
