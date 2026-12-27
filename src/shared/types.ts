export type UserRole = 'admin' | 'viewer';

export type TournamentFormat = 'swiss_dutch' | 'swiss_standard';
export type Round1Seeding = 'elo' | 'random';
export type TournamentStatus = 'draft' | 'ongoing' | 'completed';
export type RoundStatus = 'draft' | 'published' | 'completed';

export type MatchResult =
  | 'pending'
  | '1-0'
  | '0-1'
  | '0.5-0.5'
  | '1-0F'
  | '0-1F'
  | '0-0F'
  | 'bye';

export type TiebreakCriterion =
  | 'buchholz'
  | 'buchholz_cut1'
  | 'sonneborn_berger'
  | 'direct_encounter'
  | 'wins';

export const DEFAULT_TIEBREAK_ORDER: TiebreakCriterion[] = [
  'buchholz_cut1',
  'buchholz',
  'sonneborn_berger',
  'direct_encounter',
  'wins',
];

export const TIEBREAK_LABELS: Record<TiebreakCriterion, string> = {
  buchholz: 'Buchholz',
  buchholz_cut1: 'Buchholz Cut-1',
  sonneborn_berger: 'Sonneborn-Berger',
  direct_encounter: 'Đối kháng trực tiếp',
  wins: 'Số ván thắng',
};

export const RESULT_LABELS: Record<MatchResult, string> = {
  pending: 'Chưa thi đấu',
  '1-0': '1 - 0 (Trắng thắng)',
  '0-1': '0 - 1 (Đen thắng)',
  '0.5-0.5': '0,5 - 0,5 (Hòa)',
  '1-0F': '1 - 0F (Đen vắng mặt)',
  '0-1F': '0 - 1F (Trắng vắng mặt)',
  '0-0F': '0 - 0F (Cả hai vắng)',
  bye: 'Miễn đấu (Bye)',
};

export interface PlayerDTO {
  id: number;
  code: string;
  fullName: string;
  email: string | null;
  studentId: string | null;
  faculty: string | null;
  major: string | null;
  elo: number | null;
  isActive: boolean;
  tournamentCount?: number;
  createdAt?: string;
}

export interface TournamentPlayerDTO {
  id: number;
  tournamentId: number;
  playerId: number;
  code: string;
  fullName: string;
  email: string | null;
  studentId: string | null;
  faculty: string | null;
  major: string | null;
  elo: number | null;
  isActive: boolean;
  seedNumber: number | null;
  withdrawn: boolean;
  withdrawnAfterRound: number | null;
}

export interface TournamentDTO {
  id: number;
  name: string;
  date: string;
  expectedPlayers: number;
  totalRounds: number;
  currentRound: number;
  format: TournamentFormat;
  round1Seeding: Round1Seeding;
  tiebreakOrder: TiebreakCriterion[];
  status: TournamentStatus;
  notes: string;
  byePoints: number;
  participantCount?: number;
  draftRoundNumber?: number | null;
  createdAt?: string;
}

export interface MatchDTO {
  id: number;
  tournamentId: number;
  roundId: number;
  roundNumber: number;
  boardNumber: number;
  whitePlayerId: number | null;
  whiteCode: string | null;
  whiteName: string | null;
  whiteElo: number | null;
  blackPlayerId: number | null;
  blackCode: string | null;
  blackName: string | null;
  blackElo: number | null;
  isBye: boolean;
  result: MatchResult;
  notes: string;
}

export interface RoundDTO {
  id: number;
  tournamentId: number;
  roundNumber: number;
  status: RoundStatus;
  publishedAt: string | null;
  matches: MatchDTO[];
}

export interface StandingRow {
  rank: number;
  playerId: number;
  code: string;
  fullName: string;
  elo: number | null;
  seedNumber: number | null;
  withdrawn: boolean;
  score: number;
  wins: number;
  draws: number;
  losses: number;
  forfeits: number;
  byes: number;
  whiteCount: number;
  blackCount: number;
  buchholz: number;
  buchholzCut1: number;
  sonnebornBerger: number;
  directEncounter: number;
  tiebreakValues: Record<TiebreakCriterion, number>;
}

export interface PlayerMatchHistory {
  roundNumber: number;
  boardNumber: number;
  color: 'white' | 'black' | 'bye';
  opponentId: number | null;
  opponentCode: string | null;
  opponentName: string | null;
  opponentElo: number | null;
  result: MatchResult;
  scoreEarned: number;
  isForfeit: boolean;
}

export const PRIMARY_ADMIN_EMAIL = '2656120064@hcmussh.edu.vn';

export interface AuthUserDTO {
  id: number;
  uid: string;
  email: string;
  displayName: string;
  role: UserRole;
  isPrimaryAdmin?: boolean;
}
