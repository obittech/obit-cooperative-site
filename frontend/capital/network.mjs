const descriptions = {
  unilevel: 'Connections follow direct invitations.',
  binary: 'Each member has two branches. Additional placements fill the nearest available branch.',
  matrix: 'Each member has three branches. Additional placements fill the nearest available branch.',
  global: 'Positions show the pilot registration sequence for you and your referral network.',
};

export function renderNetwork(document, container, description, model, records) {
  description.textContent = descriptions[model];
  container.replaceChildren();
  if (!records.length) {
    const item = document.createElement('li');
    item.textContent = 'No recorded positions yet.';
    container.append(item);
    return;
  }

  const branches = new Map();
  for (const position of records) {
    const item = document.createElement('li');
    const box = document.createElement('div');
    box.className = 'network-box';
    const name = document.createElement('strong');
    name.textContent = position.member_code;
    const detail = document.createElement('span');
    const location = model === 'global' ? 'Position ' + position.ordinal
      : position.parent_code ? 'Under ' + position.parent_code +
        (model === 'unilevel' ? '' : ' · Branch ' + position.branch)
        : 'Your position';
    detail.textContent = location + (position.status === 'WITHDRAWN' ? ' · Withdrawn' : '');
    box.append(name, detail);
    item.append(box);
    const parent = branches.get(position.parent_code);
    if (parent) {
      if (!parent.children) {
        parent.children = document.createElement('ol');
        parent.item.append(parent.children);
      }
      parent.children.append(item);
    } else {
      container.append(item);
    }
    branches.set(position.member_code, { item, children: null });
  }
}
