// Defensive / utility actions hidden from opener, burst, and priority
// displays (they still appear in the cast-stats table). IDs verified against
// XIVAPI Action names. Rotational utility (True North, Swiftcast, Lucid
// Dreaming, job gauge tools) is deliberately NOT excluded.
export const EXCLUDED_ABILITIES = new Set([
  3, // Sprint
  17, // Sentinel
  22, // Bulwark
  30, // Hallowed Ground
  40, // Thrill of Battle
  43, // Holmgang
  44, // Vengeance
  3540, // Divine Veil
  3542, // Sheltron
  3551, // Raw Intuition
  3552, // Equilibrium
  3636, // Shadow Wall
  3638, // Living Dead
  7385, // Passage of Arms
  7388, // Shake It Off
  7393, // The Blackest Night
  7498, // Third Eye
  7531, // Rampart
  7533, // Provoke
  7535, // Reprisal
  7537, // Shirk
  7538, // Interject
  7540, // Low Blow
  7541, // Second Wind
  7542, // Bloodbath
  7548, // Arm's Length
  7549, // Feint
  7551, // Head Graze
  7557, // Peloton
  7559, // Surecast
  7560, // Addle
  7863, // Leg Sweep
  16140, // Camouflage
  16148, // Nebula
  16152, // Superbolide
  16160, // Heart of Light
  16161, // Heart of Stone
  16471, // Dark Missionary
  // Tank stances (enmity toggles, not rotational actions)
  28, // Iron Will
  32065, // Release Iron Will
  48, // Defiance
  32066, // Release Defiance
  3629, // Grit
  32067, // Release Grit
  16142, // Royal Guard
  32068, // Release Royal Guard
]);
