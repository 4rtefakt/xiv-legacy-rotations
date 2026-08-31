// The 21 combat jobs: FFLogs specName <-> site slug <-> display name <-> role.
// icon = framed job icon id (062100 + ClassJob id), served from
// https://xivapi.com/i/062000/<icon>.png
export const JOBS = [
  { spec: 'Paladin', slug: 'pld', name: 'Paladin', role: 'tank', icon: '062119' },
  { spec: 'Warrior', slug: 'war', name: 'Warrior', role: 'tank', icon: '062121' },
  { spec: 'DarkKnight', slug: 'drk', name: 'Dark Knight', role: 'tank', icon: '062132' },
  { spec: 'Gunbreaker', slug: 'gnb', name: 'Gunbreaker', role: 'tank', icon: '062137' },
  { spec: 'WhiteMage', slug: 'whm', name: 'White Mage', role: 'healer', icon: '062124' },
  { spec: 'Scholar', slug: 'sch', name: 'Scholar', role: 'healer', icon: '062128' },
  { spec: 'Astrologian', slug: 'ast', name: 'Astrologian', role: 'healer', icon: '062133' },
  { spec: 'Sage', slug: 'sge', name: 'Sage', role: 'healer', icon: '062140' },
  { spec: 'Monk', slug: 'mnk', name: 'Monk', role: 'melee', icon: '062120' },
  { spec: 'Dragoon', slug: 'drg', name: 'Dragoon', role: 'melee', icon: '062122' },
  { spec: 'Ninja', slug: 'nin', name: 'Ninja', role: 'melee', icon: '062130' },
  { spec: 'Samurai', slug: 'sam', name: 'Samurai', role: 'melee', icon: '062134' },
  { spec: 'Reaper', slug: 'rpr', name: 'Reaper', role: 'melee', icon: '062139' },
  { spec: 'Viper', slug: 'vpr', name: 'Viper', role: 'melee', icon: '062141' },
  { spec: 'Bard', slug: 'brd', name: 'Bard', role: 'ranged', icon: '062123' },
  { spec: 'Machinist', slug: 'mch', name: 'Machinist', role: 'ranged', icon: '062131' },
  { spec: 'Dancer', slug: 'dnc', name: 'Dancer', role: 'ranged', icon: '062138' },
  { spec: 'BlackMage', slug: 'blm', name: 'Black Mage', role: 'caster', icon: '062125' },
  { spec: 'Summoner', slug: 'smn', name: 'Summoner', role: 'caster', icon: '062127' },
  { spec: 'RedMage', slug: 'rdm', name: 'Red Mage', role: 'caster', icon: '062135' },
  { spec: 'Pictomancer', slug: 'pct', name: 'Pictomancer', role: 'caster', icon: '062142' },
];

export const jobBySpec = (spec) => JOBS.find((j) => j.spec === spec);
export const jobBySlug = (slug) => JOBS.find((j) => j.slug === slug);

// The five legacy ultimates, matched by name against worldData during discovery.
// slug/level are ours; FFLogs encounter IDs live in the D1 config table.
export const ENCOUNTERS = [
  { slug: 'ucob', level: 70, match: /unending coil/i, name: 'The Unending Coil of Bahamut (Ultimate)' },
  { slug: 'uwu', level: 70, match: /ultima weapon.*ultimate|weapon's refrain/i, name: "The Weapon's Refrain (Ultimate)" },
  { slug: 'tea', level: 80, match: /epic of alexander/i, name: 'The Epic of Alexander (Ultimate)' },
  { slug: 'dsr', level: 90, match: /dragonsong/i, name: "Dragonsong's Reprise (Ultimate)" },
  { slug: 'top', level: 90, match: /omega protocol/i, name: 'The Omega Protocol (Ultimate)' },
];

export const encounterBySlug = (slug) => ENCOUNTERS.find((e) => e.slug === slug);
