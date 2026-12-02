const sampleMembers = ['Member A', 'Member B', 'Member C', 'Member D', 'Member E', 'Member F', 'Member G', 'Member H'];

export function sampleNetwork(model) {
  if (model === 'unilevel') {
    return {
      description: 'Direct introductions share a level. A member can introduce any number of people.',
      levels: [sampleMembers.slice(0, 4), sampleMembers.slice(4, 7), sampleMembers.slice(7)],
    };
  }
  if (model === 'global') {
    return {
      description: 'Everyone takes a position in one sequence.',
      levels: sampleMembers.map(member => [member]),
    };
  }
  const width = model === 'binary' ? 2 : 3;
  const levels = [];
  for (let offset = 0, capacity = width; offset < sampleMembers.length; offset += capacity, capacity *= width) {
    levels.push(sampleMembers.slice(offset, offset + capacity));
  }
  return {
    description: model === 'binary'
      ? 'Each position has up to two branches. This example fills each level in order.'
      : 'This example fills up to three positions below each member before adding another level.',
    levels,
  };
}
