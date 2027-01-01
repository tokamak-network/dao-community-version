// Agenda status rules, kept free of imports so they can be unit tested in plain Node.
//
// Rules follow DAOAgendaManager (tokamak-network/tokamak-dao-contracts, contracts/dao/DAOAgendaManager.sol):
// - newAgenda():        status = NOTICE, noticeEndTimestamp = created + notice period, voting timestamps = 0
// - isVotableStatus():  block.timestamp <= votingEndTimestamp
//                       || (status == NOTICE && noticeEndTimestamp <= block.timestamp)
// - castVote():         if status == NOTICE, the first vote calls _startVoting(), which sets
//                       votingStartedTimestamp = now, votingEndTimestamp = now + votingPeriodInSeconds,
//                       executableLimitTimestamp = votingEndTimestamp + executingPeriodSeconds, status = VOTING
// - canExecuteAgenda(): status == WAITING_EXEC && votingEndTimestamp <= now <= executableLimitTimestamp && !executed
//
// So after the notice period ends, an agenda stays in NOTICE (on chain) with no voting period until
// somebody casts the first vote. It is votable in that state, but voting is not "in progress" yet.

export const AgendaStatus = {
  NONE: 0,
  NOTICE: 1,
  VOTING: 2,
  WAITING_EXEC: 3,
  EXECUTED: 4,
  ENDED: 5,
} as const;

export interface AgendaStatusInput {
  status?: number; // on-chain status (LibAgenda.AgendaStatus), if known
  noticeEndTimestamp: bigint;
  votingStartedTimestamp: bigint;
  votingEndTimestamp: bigint;
  executableLimitTimestamp: bigint;
  executedTimestamp: bigint;
  executed: boolean;
  countingYes: bigint;
  countingNo: bigint;
  countingAbstain: bigint;
}

export function nowSeconds(): bigint {
  return BigInt(Math.floor(Date.now() / 1000));
}

/**
 * True when the notice period is over but no vote has been cast yet, so the voting period
 * has not started. DAOAgendaManager.isVotableStatus() returns true in this state and the
 * first vote starts the voting period.
 */
export function isAwaitingFirstVote(agenda: AgendaStatusInput, now: bigint = nowSeconds()): boolean {
  if (agenda.executed || agenda.executedTimestamp > BigInt(0)) return false;
  // If the on-chain status is known, only NOTICE can be in this state (e.g. not an agenda the owner ended).
  if (agenda.status !== undefined && agenda.status !== AgendaStatus.NOTICE) return false;
  return (
    agenda.votingStartedTimestamp === BigInt(0) &&
    agenda.noticeEndTimestamp > BigInt(0) &&
    now >= agenda.noticeEndTimestamp
  );
}

/**
 * Status used by the UI. VOTING means "votes can be cast now" (the Vote button is shown);
 * use isAwaitingFirstVote() to tell "voting not started yet" apart from "voting in progress".
 */
export function calculateAgendaStatus(
  agenda: AgendaStatusInput,
  quorum: bigint,
  now: bigint = nowSeconds()
): number {
  // 이미 실행된 경우
  if (agenda.executed || agenda.executedTimestamp > BigInt(0)) {
    return AgendaStatus.EXECUTED;
  }

  // NOTICE 상태: 공지 기간이 아직 끝나지 않음
  if (agenda.noticeEndTimestamp > BigInt(0) && now < agenda.noticeEndTimestamp) {
    return AgendaStatus.NOTICE;
  }

  // VOTING 상태: 투표 기간 중
  if (agenda.votingStartedTimestamp > BigInt(0) && now < agenda.votingEndTimestamp) {
    return AgendaStatus.VOTING;
  }

  // 투표가 종료된 경우 처리
  if (agenda.votingStartedTimestamp > BigInt(0) && now >= agenda.votingEndTimestamp) {
    const totalVotes = agenda.countingYes + agenda.countingNo + agenda.countingAbstain;
    const hasQuorum = totalVotes >= quorum;
    const isApproved = agenda.countingYes > agenda.countingNo;

    // 승인되고 quorum을 만족한 경우 → 실행 대기
    if (hasQuorum && isApproved && now < agenda.executableLimitTimestamp) {
      return AgendaStatus.WAITING_EXEC;
    }
  }

  // 공지 기간은 끝났지만 아직 첫 투표가 없음: 컨트랙트상 투표 가능 (첫 투표가 투표 기간을 시작)
  if (isAwaitingFirstVote(agenda, now)) {
    return AgendaStatus.VOTING;
  }

  // 그 외 모든 경우는 종료
  return AgendaStatus.ENDED;
}
