"use client";

import React, {
  createContext,
  useContext,
  useEffect,
  useState,
  ReactNode,
  useCallback,
  useMemo,
  useRef,
  memo,
} from "react";
import { useAccount, useChainId } from 'wagmi'

// import { DAOProvider, useDAOContext } from "@/contexts/DAOContext";
// import { AgendaProvider, useAgenda } from "@/contexts/AgendaContext";
import { CombinedDAOContextType } from "@/types/combined-dao";
import { CommitteeMember, VoterInfo, Candidate } from "@/types/dao";
import {
  AgendaWithMetadata,
  AgendaCreatedEvent,
  AgendaAction,
} from "@/types/agenda";

import { DEFAULT_CONTRACT_INFO } from "@/constants/dao";
import { CONTRACTS, CONTRACT_READ_SETTINGS } from "@/config/contracts";

import { daoAgendaManagerAbi } from "@/abis/dao-agenda-manager";
import { DAO_ABI } from "@/abis/dao";

import { chain } from "@/config/chain";
import { MESSAGES, AGENDA_STATUS, METADATA_CACHE_CONFIG } from "@/constants/dao";

import { createRobustPublicClient, readContractWithRetry } from "@/lib/rpc-utils";
import { createPublicClient, http } from "viem";

import {
  getAllAgendaMetadata,
  getAllAgendaMetadataWithStatus,
  fetchAgendaEvents,
  getNetworkName,
  getLatestBlockNumber,
  getMetadataUrl,
  AgendaMetadata
} from "@/lib/utils";
import { queueRPCRequest, getSharedPublicClient } from "@/lib/shared-rpc-client";
// 분리된 핸들러 함수들 import
import {
  createAgendaCreatedHandler,
  createAgendaVoteCastedHandler,
  createAgendaExecutedHandler
} from "@/lib/agenda-event-handlers";

import {
  createMemberChangedHandler,
  createActivityRewardClaimedHandler,
  createLayer2RegisteredHandler
} from "@/lib/dao-event-handlers";

// 모듈화된 DAO Context 함수들 import
import { createDAOContextFunctions, type DAOContextFunctions } from "@/lib/dao-context-functions";
import { createAgendaContextFunctions, getCreatorAddress, getCreatorSignature } from "@/lib/agenda-context-functions";

import { setupAgendaEventMonitoring } from "@/lib/agenda-event-monitor";
import { setupEventMonitoring } from "@/lib/dao-event-monitor";
import { clearAgendaMetadataCache, isAgendaMetadataKnownMissing } from "@/lib/agenda-metadata";

// AgendaPagination 클래스 제거 - Context에서 직접 페이지네이션 관리

// 🎯 전역 변수로 중복 로딩 방지 (페이지 이동 시에도 유지)
let loadedMaxMembers: boolean = false;
let loadedCommitteeMembers: boolean = false;

// Context 생성
const CombinedDAOContext = createContext<CombinedDAOContextType | undefined>(undefined);


const CombinedDAOProvider = memo(function CombinedDAOProvider({ children }: { children: ReactNode }) {
  const { address, isConnected } = useAccount()

  // 🔍 렌더링 원인 추적
  const renderCount = useRef(0);
  const prevProps = useRef({ address, isConnected });

  renderCount.current += 1;

  // 이전 props와 비교
  const propsChanged =
    prevProps.current.address !== address ||
    prevProps.current.isConnected !== isConnected;

  // 🎯 디버그 로깅
  useEffect(() => {
    console.log('🏛️ CombinedDAOProvider: Render #', renderCount.current, {
      isConnected,
      address: address ? `${address.slice(0, 6)}...${address.slice(-4)}` : null,
      propsChanged
    })
  }, [isConnected, address, propsChanged])

  // 🎯 상태 관리 - Context에서 직접 관리 (sample-2 방식)
  const [committeeStatusMessage, setCommitteeStatusMessage] = useState("");
  const [agendaStatusMessage, setAgendaStatusMessage] = useState("");
  const [statusMessage, setStatusMessage] = useState("");
  const [lastFetchTimestamp, setLastFetchTimestamp] = useState<number>(0);
  const [previousConnectionState, setPreviousConnectionState] = useState<boolean | null>(null);

  // 이전 props 업데이트
  prevProps.current = { address, isConnected };

    // 🎯 Committee Members 상태를 전역 상태와 동기화
  const [committeeMembers, setCommitteeMembers] = useState<CommitteeMember[]>();
  const [isLoadingMembers, setIsLoadingMembers] = useState(false);
  const [membersError, setMembersError] = useState<string | null>(null);
  const [maxMember, setMaxMember] = useState<number>(0);
  const [isMember, setIsMember] = useState<boolean>(false);

  // 🎯 Layer2 Candidates 캐싱 상태
  const [layer2Total, setLayer2Total] = useState<number>(0);
  const [layer2Candidates, setLayer2Candidates] = useState<Candidate[]>([]);
  const [isLoadingLayer2, setIsLoadingLayer2] = useState(false);
  const [layer2Error, setLayer2Error] = useState<string | null>(null);
  const [hasLoadedLayer2Once, setHasLoadedLayer2Once] = useState(false);


  // 🎯 Challenge Analysis 상태
  const [globalChallengeCandidates, setGlobalChallengeCandidates] = useState<any[]>([]);
  const [analysisCompletedTime, setAnalysisCompletedTime] = useState<Date | null>(null);
  const [challengeProgress, setChallengeProgress] = useState({
    step: 'idle' as 'idle' | 'loading-layer2' | 'checking-members' | 'completed' | 'error',
    currentMemberIndex: 0,
    totalMembers: 0,
    message: '',
    error: ''
  });

  // 🎯 Agenda 상태 관리
  const [agendas, setAgendas] = useState<AgendaWithMetadata[]>([]);
  const [isLoadingAgendas, setIsLoadingAgendas] = useState(false);
  const [agendasError, setAgendasError] = useState<string | null>(null);
  const [hasLoadedOnce, setHasLoadedOnce] = useState(false);
  const [events, setEvents] = useState<AgendaCreatedEvent[]>([]);
  const [isPolling, setIsPolling] = useState(true);
  const [progress, setProgress] = useState<{
    current: bigint;
    total: bigint;
    percentage: number;
  } | null>(null);

  // 컨트랙트 설정값들
  const [createAgendaFees, setCreateAgendaFees] = useState<bigint | null>(null);
  const [minimumNoticePeriodSeconds, setMinimumNoticePeriodSeconds] = useState<bigint | null>(null);
  const [minimumVotingPeriodSeconds, setMinimumVotingPeriodSeconds] = useState<bigint | null>(null);
  const [agendaQuorum, setAgendaQuorum] = useState<bigint | null>(null);

  // 페이지네이션 상태를 Context에서 직접 관리
  const [totalAgendaCount, setTotalAgendaCount] = useState<number>(0);
  const [currentPage, setCurrentPage] = useState<number>(0);
  const [loadedPages, setLoadedPages] = useState<Set<number>>(new Set());
  const [paginatedAgendas, setPaginatedAgendas] = useState<AgendaWithMetadata[]>([]);
  const [isPaginationLoading, setIsPaginationLoading] = useState(false);
  const [paginationError, setPaginationError] = useState<string | null>(null);
  const [paginationStatus, setPaginationStatus] = useState('');
  const pageSize = 10;

  // // totalAgendaCount 변경 추적
  // useEffect(() => {
  //   console.log('🔍 [Context] totalAgendaCount changed:', totalAgendaCount);
  // }, [totalAgendaCount]);

  // 메타데이터 ID 목록 캐싱
  // 초기 총 아젠다 수 로딩을 한 번만 시작하기 위한 ref (effect가 다시 돌아도 중복 요청하지 않음)
  const totalCountRequestedRef = useRef(false);

  // Runtime checks for contract addresses
  if (!CONTRACTS.daoAgendaManager.address) {
    throw new Error('DAO_AGENDA_MANAGER_ADDRESS is not configured');
  }
  if (!CONTRACTS.daoCommittee.address) {
    throw new Error('DAO_COMMITTEE_PROXY_ADDRESS is not configured');
  }


  //----------------------------------------
  // DAO 모듈 - 핵심 DAO 기능들 (모듈화)
  //----------------------------------------

  // 모듈화된 DAO 함수들 생성
  const daoFunctions = useMemo(() => createDAOContextFunctions(
    // 상태 업데이트 함수들
    setMaxMember,
    setCommitteeMembers,
    setIsLoadingMembers,
    setMembersError,
    setCommitteeStatusMessage,
    setLayer2Candidates,
    setLayer2Total,
    setIsLoadingLayer2,
    setLayer2Error,
    setHasLoadedLayer2Once,
    // 현재 상태값들
    maxMember,
    committeeMembers,
    lastFetchTimestamp,
    hasLoadedLayer2Once,
    layer2Candidates
  ), [
    maxMember, committeeMembers, lastFetchTimestamp,
    hasLoadedLayer2Once, layer2Candidates
  ]);

  // 📍 agendaFunctions는 hasValidAgendaWithMetadata 정의 이후로 이동됨


  // 📍 초기 데이터 로드는 agendaFunctions 정의 이후로 이동됨

  // 연결 상태 변경 시 처리
  useEffect(() => {
    if (previousConnectionState !== null && previousConnectionState !== isConnected) {


      if (isConnected && address) {
        // 연결되었을 때 멤버 여부 확인
        const memberStatus = daoFunctions.isCommitteeMember(address);
        setIsMember(memberStatus);

      } else {
        // 연결 해제되었을 때
        setIsMember(false);
      }
    }
    setPreviousConnectionState(isConnected);
  }, [isConnected, address, previousConnectionState, daoFunctions]);


  //----------------------------------------
  // Events
  //----------------------------------------

    // AgendaPagination 인스턴스 제거 - Context에서 직접 상태 관리

  // Context 기반 upsert 함수 - pagination 인스턴스 없이 직접 상태 업데이트
  const contextUpsertAgenda = useCallback((agenda: AgendaWithMetadata) => {
    setPaginatedAgendas(prev => {
      const existingIndex = prev.findIndex(a => a.id === agenda.id);
      if (existingIndex >= 0) {
        // 기존 아젠다 업데이트
        const updated = [...prev];
        updated[existingIndex] = agenda;
        return updated;
      } else {
        // 새 아젠다 추가 (ID 순서대로 정렬 유지)
        const newList = [...prev, agenda].sort((a, b) => b.id - a.id);
        return newList;
      }
    });
  }, []);

    // 중복 이벤트 방지용 ref
  const refreshCountTimeoutRef = useRef<NodeJS.Timeout | null>(null);

  // 메타데이터 캐시 초기화는 아래 loadMetadataCache 정의 이후에 배치

  // 이벤트 모니터링 useEffect: deps 최소화
  useEffect(() => {
    // 개발 모드 Fast Refresh로 인한 중복 구독 방지 (최소 변경)
    if (typeof window !== 'undefined') {
      if ((window as any).__agendaWatcherInited) {
        return;
      }
      (window as any).__agendaWatcherInited = true;
    }

    const updateAgendaData = agendaFunctions.updateAgendaData || (async () => {});
    const getAgenda = agendaFunctions.getAgenda || (async () => null);

    // totalAgendaCount 업데이트를 포함한 커스텀 핸들러
    const handleAgendaCreated = async (data: any) => {
      const agendaId = Number(data.id);

      // 먼저 totalAgendaCount를 즉시 업데이트 (validation 문제 방지)
      refreshTotalAgendaCount(0); // 지연없이 즉시 실행

      const newAgenda = await updateAgendaData(agendaId, true);
      if (contextUpsertAgenda && newAgenda) {
        contextUpsertAgenda(newAgenda);
      }
    };
    const handleAgendaVoteCasted = createAgendaVoteCastedHandler(
      updateAgendaData,
      contextUpsertAgenda
    );
    const handleAgendaExecuted = createAgendaExecutedHandler(
      updateAgendaData,
      contextUpsertAgenda
    );


    const cleanupAgenda = setupAgendaEventMonitoring(
      handleAgendaCreated,
      handleAgendaVoteCasted,
      handleAgendaExecuted
    );
    return () => {
      cleanupAgenda?.();
      if (typeof window !== 'undefined') {
        (window as any).__agendaWatcherInited = false;
      }
    };
  }, [chain.id, CONTRACTS.daoAgendaManager.address, contextUpsertAgenda]);

  // DAO 이벤트 모니터링 설정
  useEffect(() => {
    // DAO 이벤트 핸들러들 생성
    const handleMemberChanged = createMemberChangedHandler(daoFunctions.refreshSpecificMember);
    const handleActivityRewardClaimed = createActivityRewardClaimedHandler(
      daoFunctions.refreshSpecificMember,
      maxMember,
      committeeMembers
    );
    const handleLayer2Registered = createLayer2RegisteredHandler(daoFunctions.resetLayer2Cache);

    // DAO 이벤트 모니터링 설정
    const cleanupDAO = setupEventMonitoring(
      chain.id,
      handleMemberChanged,
      handleActivityRewardClaimed,
      handleLayer2Registered
    );

    // 컴포넌트 언마운트 시 이벤트 워처 정리
    return cleanupDAO;
  }, [chain.id, CONTRACTS.daoCommittee.address, maxMember, committeeMembers, daoFunctions.refreshSpecificMember, daoFunctions.resetLayer2Cache]);

  // 메타데이터 존재 여부
  // 메타데이터 파일은 raw.githubusercontent.com에서 안건별로 직접 읽는다 (lib/agenda-metadata.ts).
  // 최근에 404(파일 없음)를 받은 안건만 "없음"으로 보고, 나머지는 읽기를 시도한다.
  // (예전에는 GitHub REST API로 번호 목록을 받았는데, 인터넷 주소당 시간당 60회 제한이 있어
  //  제한에 걸리면 목록 첫 페이지까지 나오지 않았다.)
  const metadataNetwork = getNetworkName(chain.id);

  const refreshMetadataIdList = useCallback(async (): Promise<Set<number> | null> => {
    // 캐시를 비워 다음 읽기가 네트워크로 가게 한다 (수동 새로고침용)
    clearAgendaMetadataCache();
    return null;
  }, []);

  const hasMetadata = useCallback((agendaId: number): boolean => {
    return !isAgendaMetadataKnownMissing(agendaId, metadataNetwork);
  }, [metadataNetwork]);

    // 아젠다 ID가 유효하고 메타데이터가 (있을 수) 있는지 확인
  const hasValidAgendaWithMetadata = useCallback((agendaId: number): boolean => {
    return agendaId >= 0 && !isAgendaMetadataKnownMissing(agendaId, metadataNetwork);
  }, [metadataNetwork]);

  // 모듈화된 Agenda 함수들 생성 (hasValidAgendaWithMetadata 이후로 이동)
  const agendaFunctions = useMemo(() => createAgendaContextFunctions(
    {
      setAgendas,
      setIsLoadingAgendas,
      setAgendasError,
      setAgendaStatusMessage,
      setHasLoadedOnce,
      setEvents,
      setIsPolling,
      setProgress,
      setCreateAgendaFees,
      setMinimumNoticePeriodSeconds,
      setMinimumVotingPeriodSeconds,
      setAgendaQuorum,
    },
    agendas,
    hasValidAgendaWithMetadata
  ), [agendas, hasValidAgendaWithMetadata]);

  // totalAgendaCount 업데이트 전용 함수 (디바운싱 포함)
  const refreshTotalAgendaCount = useCallback(async (delayMs: number = 500) => {
    // 중복 호출 방지
    if (refreshCountTimeoutRef.current) {
      clearTimeout(refreshCountTimeoutRef.current);
    }

    refreshCountTimeoutRef.current = setTimeout(async () => {
      try {
        const actualCount = await agendaFunctions.getTotalAgendaCount();
        setTotalAgendaCount(actualCount);
      } catch (error) {
        console.warn('Failed to refresh total agenda count:', error);
      }
    }, delayMs);
  }, [agendaFunctions.getTotalAgendaCount]);

  // 초기 데이터 로드 (agendaFunctions 정의 이후로 이동)
  useEffect(() => {
    const { getLoadedStates } = daoFunctions;
    const { loadedMaxMembers } = getLoadedStates();

    if (!loadedMaxMembers) {
      daoFunctions.loadMaxMembers();
    }

    // Agenda 컨트랙트 설정값들 로드 (한 번만)
    if (!createAgendaFees && !minimumNoticePeriodSeconds) {
      agendaFunctions.loadContractSettings();
    }

    // Context에서 총 아젠다 개수 초기화 (한 번만 시작)
    if (totalAgendaCount === 0 && !totalCountRequestedRef.current) {
      totalCountRequestedRef.current = true;
      setIsPaginationLoading(true);
      setPaginationError(null);
      setPaginationStatus('Loading total agenda count...');

      agendaFunctions.getTotalAgendaCount()
        .then(async (count: number) => {
          setTotalAgendaCount(count);
          setPaginationStatus(`Found ${count} total agendas`);
          // console.log('✅ [Context] Total agenda count loaded:', count);

        })
        .catch((error: any) => {
          const errorMessage = error instanceof Error ? error.message : 'Failed to get total agenda count';
          setPaginationError(errorMessage);
          setPaginationStatus(errorMessage);
          console.error('❌ [Context] Failed to load total count:', error);
          totalCountRequestedRef.current = false; // 다음 effect 실행 때 다시 시도
        })
        .finally(() => {
          setIsPaginationLoading(false);
        });
    }

  }, [hasLoadedOnce, createAgendaFees, minimumNoticePeriodSeconds, totalAgendaCount, agendaFunctions]);

  // Context에서 페이지별 아젠다 로드
  const loadAgendaPage = useCallback(async (page: number): Promise<AgendaWithMetadata[]> => {
    if (totalAgendaCount === 0) {
      console.warn('Total agenda count not loaded yet');
      return [];
    }

    setIsPaginationLoading(true);
    setPaginationError(null);
    setPaginationStatus(`Loading page ${page}...`);

    try {
      // 페이지 범위 계산 (최신순)
      const startId = Math.max(0, totalAgendaCount - (page * pageSize));
      const endId = Math.min(totalAgendaCount - 1, totalAgendaCount - ((page - 1) * pageSize) - 1);

      // console.log(`🔍 [Context] Loading page ${page}: agendas ${startId} to ${endId} (total: ${totalAgendaCount})`);

      // loadAgendaRange 함수 사용
      const pageAgendas = await agendaFunctions.loadAgendaRange(startId, endId, hasMetadata);

      // 상태 업데이트
      if (page === 1) {
        // 첫 페이지면 전체 교체
        setPaginatedAgendas(pageAgendas);
        setLoadedPages(new Set([1]));
      } else {
        // 추가 페이지면 기존 데이터에 추가
        setPaginatedAgendas(prev => {
          const existingIds = new Set(prev.map(a => a.id));
          const newAgendas = pageAgendas.filter(a => !existingIds.has(a.id));
          return [...prev, ...newAgendas];
        });
        setLoadedPages(prev => new Set([...Array.from(prev), page]));
      }

      setCurrentPage(page);
      setPaginationStatus(`Loaded ${pageAgendas.length} agendas for page ${page}`);
      // console.log(`✅ [Context] Page ${page} loaded: ${pageAgendas.length} agendas`);

      return pageAgendas;
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : `Failed to load page ${page}`;
      setPaginationError(errorMessage);
      setPaginationStatus(errorMessage);
      console.error(`❌ [Context] Failed to load page ${page}:`, error);
      return [];
    } finally {
      setIsPaginationLoading(false);
    }
  }, [totalAgendaCount, pageSize, agendaFunctions, hasMetadata]);

  // 다음 페이지 로드
  const loadNextPage = useCallback(async (): Promise<AgendaWithMetadata[]> => {
    const nextPage = currentPage + 1;
    const maxPage = Math.ceil(totalAgendaCount / pageSize);

    if (nextPage > maxPage) {
      console.warn('No more pages to load');
      return [];
    }

    return await loadAgendaPage(nextPage);
  }, [currentPage, totalAgendaCount, pageSize, loadAgendaPage]);



  // 조건이 만족되면 첫 번째 페이지 자동 로드
  useEffect(() => {
    const shouldLoadFirstPage =
      totalAgendaCount > 0 &&
      paginatedAgendas.length === 0 &&
      !isPaginationLoading &&
      loadAgendaPage; // 함수가 정의되었는지 확인

    if (shouldLoadFirstPage) {
      // console.log('🔄 [Context] Auto-loading first page...', {
      //   totalAgendaCount,
      //   metadataCacheSize: cachedMetadataIds.size,
      //   paginatedAgendasLength: paginatedAgendas.length,
      //   isPaginationLoading
      // });

      loadAgendaPage(1).catch(error => {
        console.error('❌ [Context] Failed to auto-load first page:', error);
      });
    }
  }, [totalAgendaCount, paginatedAgendas.length, isPaginationLoading, loadAgendaPage]);

  // 설명(메타데이터)을 일시적으로 읽지 못한 안건만 잠시 뒤 다시 읽는다 (최대 3번, 30초·60초·120초 뒤)
  const metadataRetryCountRef = useRef(0);
  useEffect(() => {
    const failedIds = paginatedAgendas.filter(a => a.metadataStatus === "error").map(a => a.id);
    if (failedIds.length === 0 || metadataRetryCountRef.current >= 3) return;
    const delayMs = 30000 * Math.pow(2, metadataRetryCountRef.current);
    const timer = setTimeout(async () => {
      metadataRetryCountRef.current += 1;
      const { metadata, statuses } = await getAllAgendaMetadataWithStatus(failedIds);
      setPaginatedAgendas(prev => prev.map(agenda => {
        if (!failedIds.includes(agenda.id)) return agenda;
        const m = metadata[agenda.id];
        if (!m) return { ...agenda, metadataStatus: statuses[agenda.id] ?? agenda.metadataStatus };
        return {
          ...agenda,
          title: m.title || agenda.title,
          description: m.description || agenda.description,
          creator: { address: getCreatorAddress(m.creator), signature: getCreatorSignature(m.creator) },
          snapshotUrl: m.snapshotUrl,
          discourseUrl: m.discourseUrl,
          network: m.network,
          transaction: m.transaction,
          actions: m.actions,
          metadataStatus: "found",
        };
      }));
    }, delayMs);
    return () => clearTimeout(timer);
  }, [paginatedAgendas]);

  // 모듈화된 함수들을 사용한 contextValue
  const contextValue = useMemo(() => ({
    // DAO 관련
    isMember,
    isCommitteeMember: daoFunctions.isCommitteeMember,
    getCommitteeMemberInfo: daoFunctions.getCommitteeMemberInfo,
    committeeMembers,
    isLoadingMembers,
    membersError,
    refreshCommitteeMembers: daoFunctions.refreshCommitteeMembers,
    refreshSpecificMember: daoFunctions.refreshSpecificMember,
    layer2Total,
    layer2Candidates,
    isLoadingLayer2,
    layer2Error,
    hasLoadedLayer2Once,
    loadLayer2Candidates: daoFunctions.loadLayer2Candidates,
    resetLayer2Cache: daoFunctions.resetLayer2Cache,
    globalChallengeCandidates,
    setGlobalChallengeCandidates,
    analysisCompletedTime,
    setAnalysisCompletedTime,
    challengeProgress,
    setChallengeProgress,
    committeeStatusMessage,
    agendaStatusMessage,

    // Agenda 관련 - Context에서 직접 관리
    agendas: paginatedAgendas,
    isLoading: isPaginationLoading,
    error: paginationError,
    refreshAgendas: async () => {
      // Context 기반 페이징 시스템 재초기화
      try {
        setIsPaginationLoading(true);
        setPaginationError(null);
        setPaginationStatus('Refreshing agendas...');

        // 첫 페이지 다시 로드
        await loadAgendaPage(1);
        setPaginationStatus('Agendas refreshed successfully');
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : 'Failed to refresh agendas';
        setPaginationError(errorMessage);
        setPaginationStatus(errorMessage);
      } finally {
        setIsPaginationLoading(false);
      }
    },
    refreshAgenda: agendaFunctions.refreshAgenda || (async () => {}),
    refreshAgendaWithoutCache: agendaFunctions.refreshAgendaWithoutCache || (async (agendaId: number, overrideMetadataCache?: Set<number>) => null),
    getAgenda: agendaFunctions.getAgenda || (async () => null),
    events,
    createAgendaFees,
    minimumNoticePeriodSeconds,
    minimumVotingPeriodSeconds,
    quorum: agendaQuorum,
    getVoterInfos: agendaFunctions.getVoterInfos || (async () => []),
    getTransactionData: agendaFunctions.getTransactionData || (async () => null),
    updateAgendaCalldata: agendaFunctions.updateAgendaCalldata || (async () => {}),

    // 페이지네이션 관련 추가
    paginationState: {
      totalCount: totalAgendaCount,
      currentPage,
      loadedPages: Array.from(loadedPages),
      agendas: paginatedAgendas,
      isLoading: isPaginationLoading,
      error: paginationError
    },
    paginationStatus,
    loadAgendaPage,
    loadNextPage,
    hasMore: () => {
      // Context 상태 기반으로 더 로드할 아젠다가 있는지 확인
      const hasMoreItems = paginatedAgendas.length < totalAgendaCount;
      // console.log('🔍 [Context] hasMore check:', {
      //   paginatedCount: paginatedAgendas.length,
      //   totalCount: totalAgendaCount,
      //   hasMore: hasMoreItems
      // });
      return hasMoreItems;
    },
    getRemainingCount: () => {
      // 남은 아젠다 개수 계산
      const remaining = Math.max(0, totalAgendaCount - paginatedAgendas.length);
      // console.log('🔍 [Context] getRemainingCount:', {
      //   paginatedCount: paginatedAgendas.length,
      //   totalCount: totalAgendaCount,
      //   remaining: remaining
      // });
      return remaining;
    },
    upsertAgenda: contextUpsertAgenda,

    // 메타데이터 ID 목록 관련
    refreshMetadataIdList,
    hasMetadata,
    hasValidAgendaWithMetadata,

    // 공통
    statusMessage,
    contract: DEFAULT_CONTRACT_INFO,
    daoContract: DEFAULT_CONTRACT_INFO,
    isPolling,
    progress,
  }), [
    isMember, committeeMembers, isLoadingMembers, membersError,
    layer2Total, layer2Candidates, isLoadingLayer2, layer2Error, hasLoadedLayer2Once,
    globalChallengeCandidates, analysisCompletedTime, challengeProgress,
    events, // 기존 아젠다 state 제거, 페이징으로 교체
    createAgendaFees, minimumNoticePeriodSeconds, minimumVotingPeriodSeconds, agendaQuorum,
    statusMessage, isPolling, progress,
    daoFunctions, agendaFunctions,
    committeeStatusMessage, agendaStatusMessage,
    // 페이지네이션 관련 deps
    totalAgendaCount, currentPage, loadedPages, paginatedAgendas, isPaginationLoading, paginationError,
    paginationStatus, loadAgendaPage, loadNextPage,

    // 메타데이터 ID 목록 관련 deps
    refreshMetadataIdList, hasMetadata, hasValidAgendaWithMetadata
  ]);

  return (
    <CombinedDAOContext.Provider value={contextValue}>
      {children}
    </CombinedDAOContext.Provider>
  );
});


// 통합 hook - CombinedDAOContext 사용
export function useCombinedDAOContext() {
  const context = useContext(CombinedDAOContext);
  if (context === undefined) {
    throw new Error("useCombinedDAOContext must be used within a CombinedDAOProvider");
  }
  return context;
}


export { CombinedDAOProvider };
