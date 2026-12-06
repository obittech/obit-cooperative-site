const capitalAdminRefresh = document.getElementById('capitalRefresh');
if (capitalAdminRefresh) {
  capitalAdminRefresh.addEventListener('click', async () => {
    const token = OBIT.getSession('staff');
    if (!token) return;
    const status = document.getElementById('capitalAdminStatus');
    const rows = document.getElementById('capitalAdminRows');
    const totals = document.getElementById('capitalProgrammeTotals');
    totals.textContent = '';
    capitalAdminRefresh.disabled = true;
    rows.replaceChildren();
    status.textContent = 'Loading interest register…';
    try {
      const result = await OBIT.get('/api/admin/capital-readiness', { token });
      if (token !== OBIT.getSession('staff')) return;
      status.textContent = `Member access ${result.enabled ? 'open' : 'closed'}. ${result.totals.REGISTERED || 0} registered and ${result.totals.WITHDRAWN || 0} withdrawn.`;
      const programmes = result.programme_totals;
      totals.textContent = `Equipment access: ${programmes.equipment || 0}. Market access: ${programmes['market-access'] || 0}. Business growth: ${programmes['business-growth'] || 0}.`;
      for (const record of result.recent) {
        const row = rows.insertRow();
        const date = new Date(Number(record.updated_ms)).toLocaleString('en-NG', { timeZone: 'Africa/Lagos' });
        const placement = record.placements.map(({ model, ordinal, parent_code, branch }) =>
          model === 'global' ? 'Global line #' + ordinal
            : model + ' · ' + (parent_code ? parent_code + (model === 'unilevel' ? '' : ' / ' + branch) : 'Root'),
        ).join('; ');
        for (const value of [record.member_code, record.referrer_code || 'Direct', placement || 'No placement', record.status === 'REGISTERED' ? 'Registered' : 'Withdrawn', date]) {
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
