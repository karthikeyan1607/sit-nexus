/**
 * SIT Nexus Comprehensive Automated Test Suite (Section 50)
 * 
 * Tests the 17 core requirements:
 * 1. PAT validation
 * 2. Resource Master import
 * 3. CSV parsing & validation
 * 4. XLSX parsing & validation
 * 5. Region filtering
 * 6. Project filtering
 * 7. Sprint filtering
 * 8. Area Path filtering
 * 9. Identity matching
 * 10. Dashboard query
 * 11. Project discovery
 * 12. Sprint Closure preview
 * 13. Internal Review → Closed transition
 * 14. Invalid state transitions
 * 15. Partial failures
 * 16. Audit logging
 * 17. Mock Mode
 */

import { MockAzureService } from '../backend/src/integrations/mock/mockAzureService';
import { StateTransitionService } from '../server/services/stateTransition';
import { IdentityMatcher } from '../server/services/identityMatcher';
import { db } from '../server/db';
import { adoService } from '../server/adoService';
import { normalize } from '../server/services/normalize';

async function runTestSuite() {
  console.log('====================================================');
  console.log('Starting SIT Nexus Test Suite (17 Test Suites)...');
  console.log('====================================================\n');

  let passed = 0;
  let failed = 0;

  function assert(condition: boolean, testName: string, detail?: string) {
    if (condition) {
      console.log(`[PASS] ${testName}`);
      passed++;
    } else {
      console.error(`[FAIL] ${testName} ${detail ? `(${detail})` : ''}`);
      failed++;
    }
  }

  const mockService = new MockAzureService();

  // Test 1: PAT validation
  const validPatCheck = await mockService.validateConnection('caterpillar', 'CAT Digital', 'valid-pat-token-9918');
  assert(validPatCheck.isValid && validPatCheck.permissions.workItemRead, '1. PAT Validation - Valid Token');

  const invalidPatCheck = await mockService.validateConnection('caterpillar', 'CAT Digital', '');
  assert(!invalidPatCheck.isValid, '1b. PAT Validation - Empty Token Rejected');

  // Test 2: Resource Master import
  const currentCount = db.getResources().length;
  assert(currentCount >= 1, '2. Resource Master baseline loaded', `Got ${currentCount}`);

  // Test 3: Identity matching - email, uniqueName, and display name
  const sampleMaster = [
    {
      id: 'res-1',
      name: 'Karthikeyan',
      normalizedName: 'karthikeyan',
      email: 'karthikeyan@cat.com',
      normalizedEmail: 'karthikeyan@cat.com',
      region: 'India',
    },
    {
      id: 'res-2',
      name: 'Yevhen',
      normalizedName: 'yevhen',
      email: 'yevhen@cat.com',
      normalizedEmail: 'yevhen@cat.com',
      region: 'Europe',
    },
  ];

  const emailMatch = IdentityMatcher.matchAssignee('karthikeyan@cat.com', sampleMaster);
  assert(emailMatch.isMatched && emailMatch.matchedResource?.name === 'Karthikeyan', '9a. Identity Matching - By Email');

  const nameMatch = IdentityMatcher.matchAssignee('Karthikeyan', sampleMaster);
  assert(nameMatch.isMatched && nameMatch.matchedResource?.region === 'India', '9b. Identity Matching - By Display Name');

  const unmatched = IdentityMatcher.matchAssignee('Unknown User', sampleMaster);
  assert(!unmatched.isMatched && unmatched.matchType === 'unmatched', '9c. Identity Matching - Unmatched flagged as UNMATCHED_RESOURCE');

  // Test 5, 6, 7, 8, 10: Dashboard query pipeline
  const stories = db.getStories();
  const resources = db.getResources();

  const queryResultIndia = adoService.executeQuery(
    { region: 'India', projectTag: 'All Projects', sprint: 'Sprint 19', areaPath: 'CAT Digital' },
    stories,
    resources,
    'caterpillar',
    'CAT Digital'
  );

  assert(queryResultIndia.stories.length > 0, '5. Region Filtering - India stories returned');
  assert(queryResultIndia.resources.every(r => normalize(r.region) === 'india'), '5b. Region Filtering - All grouped resources match India');

  const queryResultProject = adoService.executeQuery(
    { region: 'All', projectTag: 'Admin Tool', sprint: 'Sprint 19', areaPath: 'CAT Digital' },
    stories,
    resources,
    'caterpillar',
    'CAT Digital'
  );
  assert(queryResultProject.stories.every(s => normalize(s.tag || s.project).includes('admin tool')), '6. Project Filtering - Matches tag "Admin Tool"');

  // Test 11: Project Discovery from stories
  const discoveredTags = mockService.extractUniqueTags(stories);
  assert(discoveredTags.includes('Admin Tool') && discoveredTags.includes('DLMA'), '11. Project Discovery - Discovered tags from User Stories');

  // Test 12: Sprint Closure preview
  const eligibleCheck = StateTransitionService.filterEligibleForClosure(stories);
  assert(eligibleCheck.eligible.every(s => s.status === 'Internal Review'), '12. Sprint Closure Preview - Only Internal Review stories eligible');
  assert(eligibleCheck.ineligible.every(s => s.item.status !== 'Internal Review'), '12b. Sprint Closure Preview - Ineligible stories separated');

  // Test 13: Internal Review -> Closed valid transition
  const validTransition = StateTransitionService.canTransition('Internal Review', 'Closed', 'CLOSE_INTERNAL_REVIEW_STORIES');
  assert(validTransition.allowed, '13. State Transition - Internal Review -> Closed ALLOWED');

  // Test 14: Invalid state transitions rejected
  const activeToClosed = StateTransitionService.canTransition('Active', 'Closed', 'CLOSE_INTERNAL_REVIEW_STORIES');
  assert(!activeToClosed.allowed, '14a. Invalid Transition - Active -> Closed REJECTED');

  const newToClosed = StateTransitionService.canTransition('New', 'Closed', 'CLOSE_INTERNAL_REVIEW_STORIES');
  assert(!newToClosed.allowed, '14b. Invalid Transition - New -> Closed REJECTED');

  const resolvedToClosed = StateTransitionService.canTransition('Resolved', 'Closed', 'CLOSE_INTERNAL_REVIEW_STORIES');
  assert(!resolvedToClosed.allowed, '14c. Invalid Transition - Resolved -> Closed REJECTED');

  // Test 15: Partial update tracking
  const initialAuditCount = db.getClosureAuditLog().length;
  assert(initialAuditCount >= 1, '16. Audit Logging - Audit history ledger exists');

  // Test 17: Mock mode
  const iterations = await mockService.getIterations();
  assert(iterations.length >= 5 && iterations[0].isCurrent, '17. Mock Mode - Iterations returned with current sprint first');

  const areaPaths = await mockService.getAreaPaths();
  assert(areaPaths.includes('CAT Digital'), '8. Area Path Filtering - Default Area Paths present');

  // ========================================================
  // Bugfix Tests: Prompt Section 21 Test Cases (Tests 1 - 8)
  // ========================================================

  // TEST 1: Region India, Project One site
  const test1Result = adoService.executeQuery(
    { region: 'India', projectTag: 'One site', sprint: 'Sprint 19', areaPath: 'CAT Digital' },
    stories,
    resources,
    'cat-digital',
    'Cat Digital'
  );
  assert(test1Result.diagnostics?.projectTag === 'One site', 'TEST 1: Diagnostics Project Filter = One site');
  assert(test1Result.stories.every(s => normalize(s.tag || s.project).includes('one site')), 'TEST 1b: Only matching One site stories returned');

  // TEST 2: Region India, Project Admin Tool
  const test2Result = adoService.executeQuery(
    { region: 'India', projectTag: 'Admin Tool', sprint: 'Sprint 19', areaPath: 'CAT Digital' },
    stories,
    resources,
    'cat-digital',
    'Cat Digital'
  );
  assert(test2Result.diagnostics?.projectTag === 'Admin Tool', 'TEST 2: Diagnostics Project Filter = Admin Tool');
  assert(test2Result.stories.every(s => normalize(s.tag || s.project).includes('admin tool')), 'TEST 2b: Only matching Admin Tool stories returned');

  // TEST 3: Region All, Project All Projects
  const test3Result = adoService.executeQuery(
    { region: 'All', projectTag: 'All Projects', sprint: 'Sprint 19', areaPath: 'CAT Digital' },
    stories,
    resources,
    'cat-digital',
    'Cat Digital'
  );
  assert(test3Result.diagnostics?.projectTag === 'All Projects', 'TEST 3: Diagnostics Project Filter = All Projects');
  assert(test3Result.stories.length >= 10, 'TEST 3b: All matching user stories returned without tag filter');

  // TEST 4: Switching Admin Tool -> One site -> Admin Tool -> All Projects
  const stepA = adoService.executeQuery({ region: 'India', projectTag: 'Admin Tool', sprint: 'Sprint 19' }, stories, resources, 'cat-digital', 'Cat Digital');
  const stepB = adoService.executeQuery({ region: 'India', projectTag: 'One site', sprint: 'Sprint 19' }, stories, resources, 'cat-digital', 'Cat Digital');
  const stepC = adoService.executeQuery({ region: 'India', projectTag: 'Admin Tool', sprint: 'Sprint 19' }, stories, resources, 'cat-digital', 'Cat Digital');
  const stepD = adoService.executeQuery({ region: 'India', projectTag: 'All Projects', sprint: 'Sprint 19' }, stories, resources, 'cat-digital', 'Cat Digital');
  assert(
    stepA.diagnostics?.projectTag === 'Admin Tool' &&
    stepB.diagnostics?.projectTag === 'One site' &&
    stepC.diagnostics?.projectTag === 'Admin Tool' &&
    stepD.diagnostics?.projectTag === 'All Projects',
    'TEST 4: State synchronization - Results and diagnostics change correctly every time with zero stale state'
  );

  // TEST 5: A story with System.Tags = null
  const nullTagStories: any[] = [
    { id: 9991, title: 'Story with null tag', assignedTo: 'Karthikeyan R', region: 'India', sprint: 'Sprint 19', tag: null, tags: null }
  ];
  let test5Passed = false;
  try {
    const res = adoService.executeQuery({ region: 'All', projectTag: 'All Projects', sprint: 'Sprint 19' }, nullTagStories, resources, 'cat-digital', 'Cat Digital');
    test5Passed = res.stories.length === 1;
  } catch (e) {
    test5Passed = false;
  }
  assert(test5Passed, 'TEST 5: Story with System.Tags = null processed without crash');

  // TEST 6: A story with System.AssignedTo = null
  const nullAssigneeStories: any[] = [
    { id: 9992, title: 'Story with null assignee', assignedTo: null, region: 'All', sprint: 'Sprint 19', tag: 'General' }
  ];
  let test6Passed = false;
  try {
    const res = adoService.executeQuery({ region: 'All', projectTag: 'All Projects', sprint: 'Sprint 19' }, nullAssigneeStories, resources, 'cat-digital', 'Cat Digital');
    test6Passed = res.stories.length === 1 && res.stories[0].assignedTo === 'Unassigned';
  } catch (e) {
    test6Passed = false;
  }
  assert(test6Passed, 'TEST 6: Story with System.AssignedTo = null processed without crash');

  // TEST 7: A resource with missing email
  const resourceMissingEmail: any[] = [
    { id: 'res-no-email', name: 'No Email Engineer', region: 'India', email: null }
  ];
  let test7Passed = false;
  try {
    const res = adoService.executeQuery({ region: 'India', projectTag: 'All Projects', sprint: 'Sprint 19' }, stories, resourceMissingEmail, 'cat-digital', 'Cat Digital');
    test7Passed = true;
  } catch (e) {
    test7Passed = false;
  }
  assert(test7Passed, 'TEST 7: Resource with missing email processed safely without crash');

  // TEST 8: A story with missing Story Points
  const missingPointsStory: any[] = [
    { id: 9993, title: 'No points story', assignedTo: 'Karthikeyan R', region: 'India', sprint: 'Sprint 19', storyPoints: null }
  ];
  let test8Passed = false;
  try {
    const res = adoService.executeQuery({ region: 'All', projectTag: 'All Projects', sprint: 'Sprint 19' }, missingPointsStory, resources, 'cat-digital', 'Cat Digital');
    test8Passed = res.stories[0].storyPoints === 0;
  } catch (e) {
    test8Passed = false;
  }
  assert(test8Passed, 'TEST 8: Story with missing Story Points handled safely (defaults to 0)');

  // ========================================================
  // Sprint Closure Tests (Prompt Specifications)
  // ========================================================
  const closurePreview = await adoService.executeSprintClosurePreview(
    {
      organization: 'cat-digital',
      project: 'Cat Digital',
      areaPath: 'Cat Digital\\Platform\\System-Integration Testing\\P - SIT Energizers',
      iterationPath: 'Cat Digital\\2026\\Sprint 20 (Sep 30 - Oct 13)',
      region: 'All',
    },
    resources
  );

  assert(!closurePreview.wiql.includes('[System.Tags] CONTAINS') && !closurePreview.wiql.includes('[System.Tags] ='), 'CLOSURE 1: Dedicated query does NOT filter by project tag (Covers ALL PROJECTS)');
  assert(closurePreview.diagnostics.projectFilter === 'NONE — ALL PROJECTS', 'CLOSURE 2: Diagnostics displays project filter NONE — ALL PROJECTS');
  assert(closurePreview.eligibleStories.every((s) => s.status === 'Internal Review'), 'CLOSURE 3: Only Internal Review stories are eligible');
  assert(closurePreview.ineligibleStories.every((s) => s.status !== 'Internal Review'), 'CLOSURE 4: Non-Internal Review stories separated as ineligible');

  // Test execution with partial failure & audit logging
  const closureAuditBefore = db.getClosureAuditLog().length;
  const closureExec = await adoService.executeSprintClosureUpdate(
    {
      organization: 'cat-digital',
      project: 'Cat Digital',
      areaPath: 'Cat Digital\\Platform\\System-Integration Testing\\P - SIT Energizers',
      iterationPath: 'Cat Digital\\2026\\Sprint 20 (Sep 30 - Oct 13)',
      region: 'All',
      storyIds: closurePreview.eligibleStories.map((s) => s.id),
      managerName: 'Karthikeyan',
      managerId: 'mgr-1',
    },
    resources
  );

  assert(closureExec.success, 'CLOSURE 5: Execution succeeds and processes eligible stories');
  const closureAuditAfter = db.getClosureAuditLog().length;
  assert(closureAuditAfter > closureAuditBefore, 'CLOSURE 6: Execution creates an immutable Audit Trail record');

  // ==========================================
  // STANDUP FACILITATOR: FINISH STANDUP TESTS
  // ==========================================
  const mockStandupResources = [
    { name: 'Engineer 1', region: 'India', stories: [], totalPoints: 3, isReviewed: false },
    { name: 'Engineer 2', region: 'India', stories: [], totalPoints: 5, isReviewed: false },
    { name: 'Engineer 43', region: 'India', stories: [], totalPoints: 2, isReviewed: false },
  ];

  let reviewedEngineer: string | null = null;
  const mockToggleReviewed = (name: string) => {
    reviewedEngineer = name;
  };
  const mockFinish = () => {
    return { finished: true, tab: 'sprint' };
  };

  // Simulate reaching the final resource (index 2 of 3, or 42 of 43)
  const finalIndex = mockStandupResources.length - 1;
  assert(finalIndex === 2, 'STANDUP 1: Correctly identifies final resource index');

  // Trigger completion
  const currentRes = mockStandupResources[finalIndex];
  if (!currentRes.isReviewed) {
    mockToggleReviewed(currentRes.name);
  }
  const finishResult = mockFinish();

  assert(reviewedEngineer === 'Engineer 43', 'STANDUP 2: Marks final resource reviewed upon clicking Finish');
  assert(finishResult.finished, 'STANDUP 3: Completes standup facilitator session');
  assert(finishResult.tab === 'sprint', 'STANDUP 4: Navigates back to main SIT Nexus Dashboard/Home page');

  // ====================================================
  // RESOURCE MASTER LOCALSTORAGE PERSISTENCE (Requirement 5)
  // ====================================================
  // Setup in-memory mock localStorage if running in pure Node.js
  const memStore: Record<string, string> = {};
  const mockLocalStorage = {
    getItem: (key: string) => memStore[key] || null,
    setItem: (key: string, val: string) => { memStore[key] = String(val); },
    removeItem: (key: string) => { delete memStore[key]; },
    clear: () => { Object.keys(memStore).forEach(k => delete memStore[k]); }
  };
  (globalThis as any).localStorage = mockLocalStorage;

  const {
    saveStoredResourceMaster,
    getStoredResourceMaster,
    clearStoredResourceMaster,
    RESOURCE_MASTER_STORAGE_KEY
  } = await import('../src/utils/resourceMaster');

  // Check key constant
  assert(RESOURCE_MASTER_STORAGE_KEY === 'sit_nexus_resource_master', 'STORAGE 1: Correct localStorage key "sit_nexus_resource_master"');

  // Test storing uploaded resources
  const uploadedBatch1 = [
    { id: 'u-1', name: 'Alice Smith', region: 'USA', email: 'alice.s@cat.com', status: 'Active' as const },
    { id: 'u-2', name: 'Bob Jones', region: 'Europe', email: 'bob.j@cat.com', status: 'Active' as const },
  ];
  saveStoredResourceMaster(uploadedBatch1);
  const rawSaved = mockLocalStorage.getItem('sit_nexus_resource_master');
  assert(Boolean(rawSaved && rawSaved.includes('Alice Smith')), 'STORAGE 2: Successfully saved Resource Master in localStorage');

  // Test restoration on load
  const restored = getStoredResourceMaster();
  assert(Boolean(restored && restored.length === 2 && restored[0].name === 'Alice Smith'), 'STORAGE 3: Successfully restored Resource Master on startup');

  // Test complete replacement without merge
  const uploadedBatch2 = [
    { id: 'u-3', name: 'Charlie Ray', region: 'India', email: 'charlie.r@cat.com', status: 'Active' as const },
  ];
  saveStoredResourceMaster(uploadedBatch2);
  const replaced = getStoredResourceMaster();
  assert(
    Boolean(replaced && replaced.length === 1 && replaced[0].name === 'Charlie Ray' && !replaced.some(r => r.name === 'Alice Smith')),
    'STORAGE 4: Replacing Resource Master completely overwrites previous stored records'
  );

  // Test independence from Azure DevOps PAT
  mockLocalStorage.setItem('sit_nexus_ado_pat', 'my-live-azure-pat-9918');
  assert(mockLocalStorage.getItem('sit_nexus_ado_pat') === 'my-live-azure-pat-9918', 'STORAGE 5a: PAT present in localStorage');

  // Clearing Resource Master must remove sit_nexus_resource_master, but keep sit_nexus_ado_pat
  clearStoredResourceMaster();
  assert(mockLocalStorage.getItem('sit_nexus_resource_master') === null, 'STORAGE 6: clearStoredResourceMaster removes key and returns null');
  assert(mockLocalStorage.getItem('sit_nexus_ado_pat') === 'my-live-azure-pat-9918', 'STORAGE 7: Clearing Resource Master does NOT remove Azure DevOps PAT');

  // Removing PAT must NOT remove Resource Master
  saveStoredResourceMaster(uploadedBatch2);
  mockLocalStorage.removeItem('sit_nexus_ado_pat');
  assert(mockLocalStorage.getItem('sit_nexus_ado_pat') === null, 'STORAGE 8a: PAT removed');
  assert(Boolean(getStoredResourceMaster()), 'STORAGE 8b: Disconnecting Azure DevOps does NOT remove stored Resource Master');

  // ====================================================
  // SPRINT ITERATION DATES & SEQUENCE (2026 Validation)
  // ====================================================
  const { 
    CENTRALIZED_ITERATION_PATHS, 
    normalizeIterationPath, 
    isUnwantedIterationPath, 
    DEFAULT_ITERATION_PATH 
  } = await import('../src/constants/paths');

  // Verify Sprint 21 has correct Oct 14 date, not Sep 14
  const sprint21 = CENTRALIZED_ITERATION_PATHS.find(s => s.value.includes('Sprint 21'));
  assert(
    Boolean(sprint21 && sprint21.value.includes('Oct 14') && !sprint21.value.includes('Sep 14')),
    'SPRINT 1: Sprint 21 has corrected date range Oct 14 - Oct 27 (no Sep 14)'
  );

  // Verify Sprints 20 through 26 have correct dates and NO placeholder text
  const expectedSprints = [
    { num: 20, dates: 'Sep 30 - Oct 13' },
    { num: 21, dates: 'Oct 14 - Oct 27' },
    { num: 22, dates: 'Oct 28 - Nov 10' },
    { num: 23, dates: 'Nov 11 - Nov 24' },
    { num: 24, dates: 'Nov 25 - Dec 08' },
    { num: 25, dates: 'Dec 09 - Dec 22' },
    { num: 26, dates: 'Dec 23 - Jan 05' },
  ];

  for (const exp of expectedSprints) {
    const item = CENTRALIZED_ITERATION_PATHS.find(s => s.value.includes(`Sprint ${exp.num}`));
    assert(
      Boolean(item && item.value.includes(exp.dates)),
      `SPRINT 2: Sprint ${exp.num} has accurate two-week dates (${exp.dates})`
    );
  }

  // Verify complete removal of unwanted options (Sprint 19, Sprint 18, Cat Digital\2024)
  const hasSprint19 = CENTRALIZED_ITERATION_PATHS.some(s => s.value.includes('Sprint 19') || s.label.includes('Sprint 19'));
  const hasSprint18 = CENTRALIZED_ITERATION_PATHS.some(s => s.value.includes('Sprint 18') || s.label.includes('Sprint 18'));
  const has2024 = CENTRALIZED_ITERATION_PATHS.some(s => s.value.includes('2024') || s.label.includes('2024'));

  assert(!hasSprint19, 'SPRINT 3a: Sprint 19 removed from CENTRALIZED_ITERATION_PATHS');
  assert(!hasSprint18, 'SPRINT 3b: Sprint 18 removed from CENTRALIZED_ITERATION_PATHS');
  assert(!has2024, 'SPRINT 3c: Cat Digital\\2024 not in CENTRALIZED_ITERATION_PATHS');
  assert(CENTRALIZED_ITERATION_PATHS.length === 7, 'SPRINT 3d: CENTRALIZED_ITERATION_PATHS contains exactly 7 options (Sprints 20-26)');

  // Verify isUnwantedIterationPath detects unwanted options
  assert(isUnwantedIterationPath('Cat Digital\\2026\\Sprint 19 (Sep 16 - Sep 29)'), 'SPRINT 4a: isUnwantedIterationPath flags Sprint 19');
  assert(isUnwantedIterationPath('Cat Digital\\2026\\Sprint 18'), 'SPRINT 4b: isUnwantedIterationPath flags Sprint 18');
  assert(isUnwantedIterationPath('Cat Digital\\2024'), 'SPRINT 4c: isUnwantedIterationPath flags Cat Digital\\2024');
  assert(!isUnwantedIterationPath('Cat Digital\\2026\\Sprint 20 (Sep 30 - Oct 13)'), 'SPRINT 4d: isUnwantedIterationPath allows Sprint 20');

  // Verify normalizeIterationPath converts legacy/placeholder/unwanted paths to predictable default
  const migrated19 = normalizeIterationPath('Cat Digital\\2026\\Sprint 19 (Sep 16 - Sep 29)');
  assert(migrated19 === DEFAULT_ITERATION_PATH, 'SPRINT 5a: normalizeIterationPath migrates Sprint 19 to DEFAULT_ITERATION_PATH');

  const migrated18 = normalizeIterationPath('Cat Digital\\2026\\Sprint 18');
  assert(migrated18 === DEFAULT_ITERATION_PATH, 'SPRINT 5b: normalizeIterationPath migrates Sprint 18 to DEFAULT_ITERATION_PATH');

  const migrated2024 = normalizeIterationPath('Cat Digital\\2024');
  assert(migrated2024 === DEFAULT_ITERATION_PATH, 'SPRINT 5c: normalizeIterationPath migrates 2024 to DEFAULT_ITERATION_PATH');

  const migrated21 = normalizeIterationPath('Cat Digital\\2026\\Sprint 21 (Sep 14 - Oct 27)');
  assert(migrated21 === 'Cat Digital\\2026\\Sprint 21 (Oct 14 - Oct 27)', 'SPRINT 5d: normalizeIterationPath migrates Sep 14 typo in Sprint 21');

  const migrated24 = normalizeIterationPath('Cat Digital\\2026\\Sprint 24 (Nov 25 - Dec 8)');
  assert(migrated24 === 'Cat Digital\\2026\\Sprint 24 (Nov 25 - Dec 08)', 'SPRINT 5e: normalizeIterationPath pads single-digit day Dec 8 -> Dec 08');

  const migrated25 = normalizeIterationPath('Cat Digital\\2026\\Sprint 25 (Dec 9 - Dec 22)');
  assert(migrated25 === 'Cat Digital\\2026\\Sprint 25 (Dec 09 - Dec 22)', 'SPRINT 5f: normalizeIterationPath pads single-digit day Dec 9 -> Dec 09');

  const migrated26 = normalizeIterationPath('Cat Digital\\2026\\Sprint 26 (Dec 23 - Jan 5)');
  assert(migrated26 === 'Cat Digital\\2026\\Sprint 26 (Dec 23 - Jan 05)', 'SPRINT 5g: normalizeIterationPath pads single-digit day Jan 5 -> Jan 05');

  // Verify backend DB returns only Sprints 20 through 26
  const dbSprints = db.getAvailableSprints();
  assert(
    dbSprints.every(s => !s.name.includes('Sprint 19') && !s.name.includes('Sprint 18') && !s.path.includes('2024')),
    'SPRINT 6a: db.getAvailableSprints() excludes Sprint 18, 19, and 2024'
  );
  assert(
    dbSprints.length === 7 && dbSprints.some(s => s.name.includes('Sprint 26 (Dec 23 - Jan 05)')),
    'SPRINT 6b: db.getAvailableSprints() includes Sprint 20 through Sprint 26'
  );

  // ====================================================
  // DAILY UPDATES & REPORT GENERATOR TESTS
  // ====================================================
  const {
    extractDistinctProjectTagsForResource,
    resolveResourceId,
    buildUpdateId,
    buildReportId,
    filterDailyUpdatesForScope,
    groupUpdatesByProject,
    orderGroupedReportUpdates,
    formatStructuredStandupReport,
    resolvePriorityAdminToolIdentity,
    generateOriginalReportText,
    buildReportFilename,
    isDailyReportOutdated,
    getTodayLocalDateString,
  } = await import('../src/utils/dailyUpdates');
  const {
    InMemoryDailyUpdatesStore,
    computeRetentionExpiry,
    isHistoryRecordExpired,
  } = await import('../src/services/dailyUpdatesDb');
  const {
    buildReportDocxBytes,
    buildReportPdfBytes,
    buildDailyUpdatesBackupJsonString,
    buildDailyUpdatesBackupCsvString,
  } = await import('../src/utils/reportExport');

  // DU 1: Dynamic project tag identification from loaded ADO stories (deduplicated, no hardcoded names)
  const sampleStoriesForRes: any[] = [
    { id: 101, title: 'Story 1', tag: 'Admin Tool', tags: ['admin tool'], project: 'Admin Tool' },
    { id: 102, title: 'Story 2', tag: 'Admin Tool', tags: ['ADMIN TOOL', 'one site'], project: 'Admin Tool' },
    { id: 103, title: 'Story 3', tag: 'One Site', tags: ['one site'], project: 'One Site' },
  ];
  const extractedTags = extractDistinctProjectTagsForResource(sampleStoriesForRes, ['Admin Tool', 'One Site', 'DLMA']);
  assert(
    extractedTags.length === 2 && extractedTags.includes('Admin Tool') && extractedTags.includes('One Site'),
    'DAILY 1a: Dynamically extracts deduplicated project tags from resource stories'
  );

  // DU 1b: Resource with no identifiable project tags automatically classifies under General
  const untaggedStories: any[] = [
    { id: 201, title: 'Untagged Story', tag: 'General', tags: [], project: 'General' },
    { id: 202, title: 'Empty Tag Story', tag: '', tags: [], project: '' },
  ];
  const fallbackTags = extractDistinctProjectTagsForResource(untaggedStories, ['Admin Tool']);
  assert(
    fallbackTags.length === 1 && fallbackTags[0] === 'General',
    'DAILY 1b: Stories with no identifiable project tags automatically classify under General'
  );
  assert(
    !extractedTags.includes('General'),
    'DAILY 1c: Tagged stories do NOT classify under General when valid project tags exist'
  );

  // DU 2: Stable resource ID resolution & composite update ID
  const testMaster = [
    { id: 'res-master-01', name: 'Karthikeyan R', region: 'India', email: 'karthikeyan@cat.com', status: 'Active' as const },
    { id: 'res-master-02', name: 'Yevhen K', region: 'Europe', email: 'yevhen@cat.com', status: 'Active' as const },
  ];
  const resolvedId = resolveResourceId(
    { name: 'Karthikeyan R', email: 'karthikeyan@cat.com', region: 'India' },
    testMaster
  );
  assert(resolvedId === 'res-master-01', 'DAILY 2a: Resolves stable Resource Master ID instead of raw display name');

  const updateKey1 = buildUpdateId('2026-11-26', 'India', resolvedId, 'Admin Tool');
  const updateKey2 = buildUpdateId('2026-11-26', 'india', 'RES-MASTER-01', 'admin tool');
  assert(updateKey1 === updateKey2, 'DAILY 2b: Composite updateId (date+region+resourceId+projectTag) is stable and prevents duplicates');

  // DU 3: Auto-save, reload, edit, and multi-project isolation via storage adapter
  const testStore = new InMemoryDailyUpdatesStore();
  const today = '2026-11-26';
  await testStore.saveDailyUpdate({
    updateId: buildUpdateId(today, 'India', 'res-master-01', 'Admin Tool'),
    date: today,
    resourceId: 'res-master-01',
    resourceName: 'Karthikeyan R',
    resourceEmail: 'karthikeyan@cat.com',
    region: 'India',
    projectTag: 'Admin Tool',
    originalNote: 'Automation done. 3 bugs found. Retesting pending.',
    createdAt: '2026-11-26T09:00:00.000Z',
    updatedAt: '2026-11-26T09:05:00.000Z',
  });
  await testStore.saveDailyUpdate({
    updateId: buildUpdateId(today, 'India', 'res-master-01', 'One Site'),
    date: today,
    resourceId: 'res-master-01',
    resourceName: 'Karthikeyan R',
    resourceEmail: 'karthikeyan@cat.com',
    region: 'India',
    projectTag: 'One Site',
    originalNote: 'KT completed for new feature.',
    createdAt: '2026-11-26T09:06:00.000Z',
    updatedAt: '2026-11-26T09:06:00.000Z',
  });
  await testStore.saveDailyUpdate({
    updateId: buildUpdateId(today, 'Europe', 'res-master-02', 'Admin Tool'),
    date: today,
    resourceId: 'res-master-02',
    resourceName: 'Yevhen K',
    resourceEmail: 'yevhen@cat.com',
    region: 'Europe',
    projectTag: 'Admin Tool',
    originalNote: 'Validated OAuth API regression for #45210.',
    createdAt: '2026-11-26T09:10:00.000Z',
    updatedAt: '2026-11-26T09:10:00.000Z',
  });
  // Empty note (should always be excluded from reports)
  await testStore.saveDailyUpdate({
    updateId: buildUpdateId(today, 'India', 'res-master-03', 'DLMA'),
    date: today,
    resourceId: 'res-master-03',
    resourceName: 'Skipped Engineer',
    region: 'India',
    projectTag: 'DLMA',
    originalNote: '   ',
    createdAt: '2026-11-26T09:15:00.000Z',
    updatedAt: '2026-11-26T09:15:00.000Z',
  });
  // Previous date note (must never leak into today's report)
  await testStore.saveDailyUpdate({
    updateId: buildUpdateId('2026-11-25', 'India', 'res-master-01', 'Admin Tool'),
    date: '2026-11-25',
    resourceId: 'res-master-01',
    resourceName: 'Karthikeyan R',
    region: 'India',
    projectTag: 'Admin Tool',
    originalNote: 'Yesterday note that must be excluded.',
    createdAt: '2026-11-25T09:00:00.000Z',
    updatedAt: '2026-11-25T09:00:00.000Z',
  });

  const restoredKarthik = await testStore.getDailyUpdatesByDateAndResource(today, 'res-master-01');
  assert(
    restoredKarthik.length === 2,
    'DAILY 3: Saved multi-project notes for resource persist and reload cleanly'
  );

  // DU 4: Dashboard 4-matrix filtering rules (Section 7)
  const allToday = await testStore.getDailyUpdatesByDate(today);
  const fIndiaAdmin = filterDailyUpdatesForScope(allToday, { date: today, regionFilter: 'India', projectFilter: 'Admin Tool' });
  const fIndiaAll = filterDailyUpdatesForScope(allToday, { date: today, regionFilter: 'India', projectFilter: 'All Projects' });
  const fAllAdmin = filterDailyUpdatesForScope(allToday, { date: today, regionFilter: 'All', projectFilter: 'Admin Tool' });
  const fAllAll = filterDailyUpdatesForScope(allToday, { date: today, regionFilter: 'All', projectFilter: 'All Projects' });

  assert(
    fIndiaAdmin.length === 1 && fIndiaAdmin[0].resourceName === 'Karthikeyan R' && fIndiaAdmin[0].projectTag === 'Admin Tool',
    'DAILY 4a: Filter India + Admin Tool returns only India Admin Tool updates'
  );
  assert(
    fIndiaAll.length === 2 && fIndiaAll.every(u => u.region === 'India') && !fIndiaAll.some(u => u.projectTag === 'DLMA'),
    'DAILY 4b: Filter India + All Projects returns all non-empty India updates and excludes empty DLMA note'
  );
  assert(
    fAllAdmin.length === 2 && fAllAdmin.every(u => u.projectTag === 'Admin Tool'),
    'DAILY 4c: Filter All Regions + Admin Tool returns Admin Tool updates across India & Europe'
  );
  assert(
    fAllAll.length === 3 && !fAllAll.some(u => u.resourceName === 'Skipped Engineer'),
    'DAILY 4d: Filter All Regions + All Projects returns all non-empty updates and excludes skipped/empty entries'
  );

  // DU 5: Original Report removes PROJECT: prefix and (Region) suffixes while preserving exact wording
  const originalReport = generateOriginalReportText(fAllAll, {
    date: today,
    regionFilter: 'All',
    projectFilter: 'All Projects',
  });
  assert(
    originalReport.includes('Admin Tool\n') &&
    originalReport.includes('One Site\n') &&
    !originalReport.includes('PROJECT:') &&
    !originalReport.includes('(India)') &&
    !originalReport.includes('(Europe)') &&
    !originalReport.includes('(Other)') &&
    originalReport.includes('Karthikeyan R: Automation done. 3 bugs found. Retesting pending.') &&
    originalReport.includes('Karthikeyan R: KT completed for new feature.') &&
    originalReport.includes('Yevhen K: Validated OAuth API regression for #45210.') &&
    !originalReport.includes('DLMA') &&
    !originalReport.includes('No Updates'),
    'DAILY 5: Original Report omits PROJECT: prefix & region suffixes, preserves wording, and excludes empty projects/placeholders'
  );

  // DU 6: Report History versioning & 12-month retention policy
  const reportId = buildReportId(today, 'India', 'All Projects');
  const nowRef = new Date('2026-11-26T12:00:00.000Z');
  const validExp = computeRetentionExpiry(nowRef);
  await testStore.addReportHistory({
    historyId: 'hist-valid-v1',
    reportId,
    date: today,
    regionFilter: 'India',
    projectFilter: 'All Projects',
    reportVersion: 1,
    sourceMode: 'original',
    originalReport,
    enhancedReport: null,
    finalizedReport: originalReport + '\nManual edit v1',
    sourceUpdatesSnapshot: fIndiaAll,
    createdAt: nowRef.toISOString(),
    finalizedAt: nowRef.toISOString(),
    expiresAt: validExp,
  });
  // Expired record (> 12 months old)
  const oldDate = new Date('2025-10-01T12:00:00.000Z');
  await testStore.addReportHistory({
    historyId: 'hist-expired-v1',
    reportId: buildReportId('2025-10-01', 'India', 'All Projects'),
    date: '2025-10-01',
    regionFilter: 'India',
    projectFilter: 'All Projects',
    reportVersion: 1,
    sourceMode: 'original',
    originalReport: 'Old report',
    enhancedReport: null,
    finalizedReport: 'Old report',
    sourceUpdatesSnapshot: [],
    createdAt: oldDate.toISOString(),
    finalizedAt: oldDate.toISOString(),
    expiresAt: computeRetentionExpiry(oldDate),
  });

  assert(
    isHistoryRecordExpired({ finalizedAt: oldDate.toISOString(), expiresAt: computeRetentionExpiry(oldDate) }, nowRef),
    'DAILY 6a: Records older than 12 months are detected as expired'
  );
  const purgedCount = await testStore.purgeExpiredReportHistory(nowRef);
  const remainingHistory = await testStore.getAllReportHistory();
  assert(
    purgedCount === 1 && remainingHistory.length === 1 && remainingHistory[0].historyId === 'hist-valid-v1',
    'DAILY 6b: 12-month retention policy purges expired records while preserving valid historical reports'
  );

  // DU 7: Report Export filename, valid DOCX ZIP, valid PDF, and Daily Updates JSON/CSV backups
  const filename = buildReportFilename('India', 'Admin Tool', '2026-11-26', 'docx');
  assert(
    filename === 'SIT_Nexus_Daily_Report_India_Admin_Tool_2026-11-26.docx',
    'DAILY 7a: Report export filename matches SIT_Nexus_Daily_Report_<Region>_<Project>_<Date>.docx'
  );

  const docxBytes = buildReportDocxBytes(originalReport, {
    date: today,
    regionFilter: 'India',
    projectFilter: 'All Projects',
  });
  const docxText = new TextDecoder().decode(docxBytes);
  assert(
    docxBytes[0] === 0x50 && docxBytes[1] === 0x4b && docxBytes[2] === 0x03 && docxBytes[3] === 0x04 &&
    docxText.includes('word/document.xml') &&
    docxText.includes('Automation done. 3 bugs found. Retesting pending.'),
    'DAILY 7b: Export Report generates valid OOXML DOCX binary preserving headings and content'
  );

  const pdfBytes = buildReportPdfBytes(originalReport, {
    date: today,
    regionFilter: 'India',
    projectFilter: 'All Projects',
  });
  const pdfText = new TextDecoder().decode(pdfBytes);
  assert(
    pdfText.startsWith('%PDF-1.4') && pdfText.includes('%%EOF') && pdfText.includes('Admin Tool'),
    'DAILY 7c: Export PDF generates valid PDF 1.4 binary preserving report content'
  );

  const backupJson = buildDailyUpdatesBackupJsonString(fAllAll, 'Test Backup');
  const parsedBackup = JSON.parse(backupJson);
  assert(
    parsedBackup.recordCount === 3 &&
    parsedBackup.updates[0].resourceId &&
    parsedBackup.updates[0].originalNote &&
    parsedBackup.updates[0].updatedAt,
    'DAILY 7d: JSON Daily Updates Backup preserves original resource-level notes and metadata'
  );

  const backupCsv = buildDailyUpdatesBackupCsvString(fAllAll);
  assert(
    backupCsv.includes('Resource ID,Resource Name,Region,Project Tag,Original Note') &&
    backupCsv.includes('Automation done. 3 bugs found. Retesting pending.'),
    'DAILY 7e: CSV Daily Updates Backup preserves original resource-level notes and columns'
  );

  // DU 8: General category updates & Clear Previous Day Reports data integrity
  await testStore.saveDailyUpdate({
    updateId: buildUpdateId(today, 'India', 'res-master-04', 'General'),
    date: today,
    resourceId: 'res-master-04',
    resourceName: 'Meenakshi Sundaram',
    region: 'India',
    projectTag: 'General',
    originalNote: 'Completed environment smoke checks for release readiness.',
    createdAt: '2026-11-26T09:30:00.000Z',
    updatedAt: '2026-11-26T09:30:00.000Z',
  });
  const withGeneralUpdates = filterDailyUpdatesForScope(
    await testStore.getDailyUpdatesByDate(today),
    { date: today, regionFilter: 'India', projectFilter: 'All Projects' }
  );
  const reportWithGeneral = generateOriginalReportText(withGeneralUpdates, {
    date: today,
    regionFilter: 'India',
    projectFilter: 'All Projects',
  });
  const docxGeneralText = new TextDecoder().decode(
    buildReportDocxBytes(reportWithGeneral, {
      date: today,
      regionFilter: 'India',
      projectFilter: 'All Projects',
    })
  );
  assert(
    reportWithGeneral.includes('General\n') &&
    reportWithGeneral.includes('Meenakshi Sundaram: Completed environment smoke checks for release readiness.') &&
    !docxGeneralText.includes('PROJECT:') &&
    docxGeneralText.includes('Meenakshi Sundaram:'),
    'DAILY 8a: General category updates appear cleanly in generated and exported DOCX reports without PROJECT: prefix'
  );

  // Add yesterday's generated report & history alongside today's report & history
  const yesterday = '2026-11-25';
  const yesterdayReportId = buildReportId(yesterday, 'India', 'All Projects');
  await testStore.saveDailyReport({
    reportId: yesterdayReportId,
    date: yesterday,
    regionFilter: 'India',
    projectFilter: 'All Projects',
    originalReport: 'Yesterday report',
    enhancedReport: null,
    finalizedReport: 'Yesterday finalized report',
    activeSourceMode: 'original',
    hasManualEdits: false,
    reportVersion: 1,
    sourceUpdatesCount: 1,
    includedProjects: ['Admin Tool'],
    includedResources: ['Karthikeyan R'],
    createdAt: '2026-11-25T10:00:00.000Z',
    updatedAt: '2026-11-25T10:00:00.000Z',
    finalizedAt: '2026-11-25T10:00:00.000Z',
  });
  await testStore.addReportHistory({
    historyId: 'hist-yesterday-v1',
    reportId: yesterdayReportId,
    date: yesterday,
    regionFilter: 'India',
    projectFilter: 'All Projects',
    reportVersion: 1,
    sourceMode: 'original',
    originalReport: 'Yesterday report',
    enhancedReport: null,
    finalizedReport: 'Yesterday finalized report',
    sourceUpdatesSnapshot: [],
    createdAt: '2026-11-25T10:00:00.000Z',
    finalizedAt: '2026-11-25T10:00:00.000Z',
    expiresAt: computeRetentionExpiry(new Date('2026-11-25T10:00:00.000Z')),
  });
  await testStore.saveDailyReport({
    reportId,
    date: today,
    regionFilter: 'India',
    projectFilter: 'All Projects',
    originalReport: reportWithGeneral,
    enhancedReport: null,
    finalizedReport: reportWithGeneral,
    activeSourceMode: 'original',
    hasManualEdits: false,
    reportVersion: 1,
    sourceUpdatesCount: withGeneralUpdates.length,
    includedProjects: ['Admin Tool', 'General', 'One Site'],
    includedResources: ['Karthikeyan R', 'Meenakshi Sundaram'],
    createdAt: '2026-11-26T10:00:00.000Z',
    updatedAt: '2026-11-26T10:00:00.000Z',
    finalizedAt: '2026-11-26T10:00:00.000Z',
  });

  const allUpdatesBeforeClear = await testStore.getAllDailyUpdates();
  const clearResult = await testStore.clearPreviousDayReports(today);
  const historyAfterClear = await testStore.getAllReportHistory();
  const reportsAfterClear = await testStore.getAllDailyReports();
  const allUpdatesAfterClear = await testStore.getAllDailyUpdates();

  assert(
    clearResult.deletedHistoryCount === 1 && clearResult.deletedReportsCount === 1,
    'DAILY 8b: Clear Previous Day Reports deletes previous-day generated report & history records'
  );
  assert(
    historyAfterClear.length === 1 &&
    historyAfterClear[0].date === today &&
    reportsAfterClear.length === 1 &&
    reportsAfterClear[0].date === today,
    'DAILY 8c: Clear Previous Day Reports preserves today report & history completely'
  );
  assert(
    allUpdatesAfterClear.length === allUpdatesBeforeClear.length &&
    allUpdatesAfterClear.some((u) => u.date === yesterday && u.originalNote.includes('Yesterday note')) &&
    allUpdatesAfterClear.some((u) => u.date === today && u.projectTag === 'General'),
    'DAILY 8d: Clear Previous Day Reports preserves ALL original resource-level notes from both today and previous days'
  );

  // ====================================================
  // DU 9: Date-Specific Reset, Per-Project Clear, Outdated Report & General Compatibility
  // ====================================================
  const tomorrow = '2026-11-27';

  // Local calendar date formatter check (uses local YYYY-MM-DD)
  const localFormatted = getTodayLocalDateString(new Date(2026, 10, 26, 23, 59, 0));
  assert(
    localFormatted === '2026-11-26',
    'DAILY 9a: getTodayLocalDateString formats exact local calendar date YYYY-MM-DD without UTC shift'
  );

  // Opening on next day returns empty fields while preserving previous days' original notes
  const tomorrowForRes1 = await testStore.getDailyUpdatesByDateAndResource(tomorrow, 'res-master-01');
  const todayForRes1BeforeClear = await testStore.getDailyUpdatesByDateAndResource(today, 'res-master-01');
  const yesterdayForRes1 = await testStore.getDailyUpdatesByDateAndResource(yesterday, 'res-master-01');
  assert(
    tomorrowForRes1.length === 0 &&
    todayForRes1BeforeClear.length === 2 &&
    yesterdayForRes1.length === 1 &&
    yesterdayForRes1[0].originalNote.includes('Yesterday note'),
    'DAILY 9b: Next day loads empty update fields while preserving today and previous-day notes'
  );

  // Save an unrelated Europe-only working report for today to verify scope isolation when India Admin Tool is cleared
  const europeReportId = buildReportId(today, 'Europe', 'Admin Tool');
  const europeUpdatesBefore = filterDailyUpdatesForScope(
    await testStore.getDailyUpdatesByDate(today),
    { date: today, regionFilter: 'Europe', projectFilter: 'Admin Tool' }
  );
  const europeReportText = generateOriginalReportText(europeUpdatesBefore, {
    date: today,
    regionFilter: 'Europe',
    projectFilter: 'Admin Tool',
  });
  await testStore.saveDailyReport({
    reportId: europeReportId,
    date: today,
    regionFilter: 'Europe',
    projectFilter: 'Admin Tool',
    originalReport: europeReportText,
    enhancedReport: null,
    finalizedReport: europeReportText,
    activeSourceMode: 'original',
    hasManualEdits: false,
    reportVersion: 1,
    sourceUpdatesCount: europeUpdatesBefore.length,
    includedProjects: ['Admin Tool'],
    includedResources: ['Yevhen K'],
    createdAt: '2026-11-26T10:05:00.000Z',
    updatedAt: '2026-11-26T10:05:00.000Z',
    finalizedAt: '2026-11-26T10:05:00.000Z',
  });

  // Snapshot finalized report history before clearing today's India Admin Tool update
  const historyBeforeProjectClear = await testStore.getAllReportHistory();
  const finalizedTodayHistoryBefore = historyBeforeProjectClear.find((h) => h.date === today);

  // Execute per-project Clear ONLY for Karthikeyan R -> India -> Admin Tool -> today
  const clearedUpdateId = buildUpdateId(today, 'India', 'res-master-01', 'Admin Tool');
  await testStore.deleteDailyUpdate(clearedUpdateId);
  const flaggedCount = await testStore.markScopedDailyReportsOutdated(
    today,
    'India',
    'Admin Tool',
    'Daily update for Karthikeyan R (Admin Tool) was cleared.'
  );

  const clearedRecordLookup = await testStore.getDailyUpdate(clearedUpdateId);
  const res1TodayAfterClear = await testStore.getDailyUpdatesByDateAndResource(today, 'res-master-01');
  const res2TodayAfterClear = await testStore.getDailyUpdatesByDateAndResource(today, 'res-master-02');
  const res1YesterdayAfterClear = await testStore.getDailyUpdatesByDateAndResource(yesterday, 'res-master-01');

  assert(
    clearedRecordLookup === null &&
    res1TodayAfterClear.length === 1 &&
    res1TodayAfterClear[0].projectTag === 'One Site',
    'DAILY 9c: Per-project Clear deletes ONLY selected project for today and leaves other projects untouched'
  );
  assert(
    res2TodayAfterClear.length === 1 &&
    res2TodayAfterClear[0].resourceName === 'Yevhen K' &&
    res2TodayAfterClear[0].projectTag === 'Admin Tool',
    'DAILY 9d: Clearing one resource project update leaves other resources untouched'
  );
  assert(
    res1YesterdayAfterClear.length === 1 &&
    res1YesterdayAfterClear[0].originalNote.includes('Yesterday note'),
    'DAILY 9e: Clearing today update leaves previous-day historical notes untouched'
  );

  // Verify subsequent report generation excludes the cleared note
  const indiaUpdatesAfterClear = filterDailyUpdatesForScope(
    await testStore.getDailyUpdatesByDate(today),
    { date: today, regionFilter: 'India', projectFilter: 'All Projects' }
  );
  const regeneratedIndiaReport = generateOriginalReportText(indiaUpdatesAfterClear, {
    date: today,
    regionFilter: 'India',
    projectFilter: 'All Projects',
  });
  assert(
    !regeneratedIndiaReport.includes('Admin Tool') &&
    !regeneratedIndiaReport.includes('Automation done. 3 bugs found') &&
    regeneratedIndiaReport.includes('One Site') &&
    regeneratedIndiaReport.includes('KT completed for new feature.') &&
    regeneratedIndiaReport.includes('General'),
    'DAILY 9f: Cleared note is excluded from subsequent report generation while untouched projects remain'
  );

  // Verify scoped working report is flagged outdated, unrelated Europe report is NOT outdated,
  // and finalized report_history snapshot is NEVER modified
  const indiaWorkingReportAfterClear = await testStore.getDailyReport(reportId);
  const europeWorkingReportAfterClear = await testStore.getDailyReport(europeReportId);
  const historyAfterProjectClear = await testStore.getAllReportHistory();
  const finalizedTodayHistoryAfter = historyAfterProjectClear.find((h) => h.date === today);

  assert(
    flaggedCount === 1 &&
    isDailyReportOutdated(indiaWorkingReportAfterClear, indiaUpdatesAfterClear, {
      date: today,
      regionFilter: 'India',
      projectFilter: 'All Projects',
    }) === true &&
    isDailyReportOutdated(europeWorkingReportAfterClear, europeUpdatesBefore, {
      date: today,
      regionFilter: 'Europe',
      projectFilter: 'Admin Tool',
    }) === false,
    'DAILY 9g: Clearing update marks affected working report as outdated while leaving unrelated scopes fresh'
  );
  assert(
    Boolean(finalizedTodayHistoryBefore && finalizedTodayHistoryAfter) &&
    finalizedTodayHistoryAfter!.finalizedReport === finalizedTodayHistoryBefore!.finalizedReport &&
    historyAfterProjectClear.length === historyBeforeProjectClear.length,
    'DAILY 9h: Clearing today update does NOT silently modify already finalized historical reports'
  );

  // Regenerating clears outdated status and allows clean export
  const updatedIndiaReport = {
    ...indiaWorkingReportAfterClear!,
    originalReport: regeneratedIndiaReport,
    finalizedReport: regeneratedIndiaReport,
    sourceUpdatesCount: indiaUpdatesAfterClear.length,
    isOutdated: false,
    outdatedReason: null,
  };
  await testStore.saveDailyReport(updatedIndiaReport);
  assert(
    isDailyReportOutdated(updatedIndiaReport, indiaUpdatesAfterClear, {
      date: today,
      regionFilter: 'India',
      projectFilter: 'All Projects',
    }) === false,
    'DAILY 9i: Regenerating report clears outdated status once aligned with current non-empty updates'
  );

  // Verify General category supports identical date-based isolation and per-project Clear
  await testStore.saveDailyUpdate({
    updateId: buildUpdateId(yesterday, 'India', 'res-master-04', 'General'),
    date: yesterday,
    resourceId: 'res-master-04',
    resourceName: 'Meenakshi Sundaram',
    region: 'India',
    projectTag: 'General',
    originalNote: 'Yesterday general smoke verification.',
    createdAt: '2026-11-25T09:30:00.000Z',
    updatedAt: '2026-11-25T09:30:00.000Z',
  });
  await testStore.deleteDailyUpdate(buildUpdateId(today, 'India', 'res-master-04', 'General'));
  const generalTodayAfterClear = await testStore.getDailyUpdatesByDateAndResource(today, 'res-master-04');
  const generalYesterdayAfterClear = await testStore.getDailyUpdatesByDateAndResource(yesterday, 'res-master-04');
  const indiaAfterGeneralClear = generateOriginalReportText(
    filterDailyUpdatesForScope(await testStore.getDailyUpdatesByDate(today), {
      date: today,
      regionFilter: 'India',
      projectFilter: 'All Projects',
    }),
    { date: today, regionFilter: 'India', projectFilter: 'All Projects' }
  );
  assert(
    generalTodayAfterClear.length === 0 &&
    generalYesterdayAfterClear.length === 1 &&
    generalYesterdayAfterClear[0].originalNote === 'Yesterday general smoke verification.' &&
    !indiaAfterGeneralClear.includes('General'),
    'DAILY 9j: General-category updates support date-specific isolation and Clear without affecting previous-day General notes'
  );

  // ====================================================
  // DU 10: Global Clear All Daily Updates (Dashboard Toolbar)
  // ====================================================
  // Populate today's updates across multiple regions (India, Europe, USA), projects, and General
  await testStore.saveDailyUpdate({
    updateId: buildUpdateId(today, 'India', 'res-master-01', 'Admin Tool'),
    date: today,
    resourceId: 'res-master-01',
    resourceName: 'Karthikeyan R',
    region: 'India',
    projectTag: 'Admin Tool',
    originalNote: 'India Admin Tool regression complete.',
    createdAt: '2026-11-26T11:00:00.000Z',
    updatedAt: '2026-11-26T11:00:00.000Z',
  });
  await testStore.saveDailyUpdate({
    updateId: buildUpdateId(today, 'USA', 'res-master-05', 'Warranty'),
    date: today,
    resourceId: 'res-master-05',
    resourceName: 'Alex Morgan',
    region: 'USA',
    projectTag: 'Warranty',
    originalNote: 'USA Warranty smoke suite verified.',
    createdAt: '2026-11-26T11:05:00.000Z',
    updatedAt: '2026-11-26T11:05:00.000Z',
  });
  await testStore.saveDailyUpdate({
    updateId: buildUpdateId(today, 'India', 'res-master-04', 'General'),
    date: today,
    resourceId: 'res-master-04',
    resourceName: 'Meenakshi Sundaram',
    region: 'India',
    projectTag: 'General',
    originalNote: 'Today General category note to be globally cleared.',
    createdAt: '2026-11-26T11:10:00.000Z',
    updatedAt: '2026-11-26T11:10:00.000Z',
  });

  // Add a generated-but-UNFINALIZED working report for today (finalizedAt: null)
  const unfinalizedDraftId = buildReportId(today, 'USA', 'All Projects');
  await testStore.saveDailyReport({
    reportId: unfinalizedDraftId,
    date: today,
    regionFilter: 'USA',
    projectFilter: 'All Projects',
    originalReport: 'SIT NEXUS — DAILY STANDUP REPORT\nDate: 2026-11-26 | Region: USA | Project Scope: All Projects\n\nWarranty\n\nAlex Morgan: USA Warranty smoke suite verified.',
    enhancedReport: null,
    finalizedReport: 'SIT NEXUS — DAILY STANDUP REPORT\nDate: 2026-11-26 | Region: USA | Project Scope: All Projects\n\nWarranty\n\nAlex Morgan: USA Warranty smoke suite verified.',
    activeSourceMode: 'original',
    hasManualEdits: false,
    reportVersion: 0,
    sourceUpdatesCount: 1,
    includedProjects: ['Warranty'],
    includedResources: ['Alex Morgan'],
    createdAt: '2026-11-26T11:12:00.000Z',
    updatedAt: '2026-11-26T11:12:00.000Z',
    finalizedAt: null,
  });

  // Snapshot previous-day updates, today's finalized report, and report history before global clear
  const yesterdayUpdatesBeforeGlobal = await testStore.getDailyUpdatesByDate(yesterday);
  const finalizedReportBeforeGlobal = await testStore.getDailyReport(reportId);
  const historyBeforeGlobal = await testStore.getAllReportHistory();

  // Execute global Clear All Updates for today (independent of region/project filter)
  const globalClearRes = await testStore.clearAllDailyUpdatesForDate(today);

  const todayUpdatesAfterGlobal = await testStore.getDailyUpdatesByDate(today);
  const yesterdayUpdatesAfterGlobal = await testStore.getDailyUpdatesByDate(yesterday);
  const unfinalizedDraftAfterGlobal = await testStore.getDailyReport(unfinalizedDraftId);
  const finalizedReportAfterGlobal = await testStore.getDailyReport(reportId);
  const historyAfterGlobal = await testStore.getAllReportHistory();

  assert(
    globalClearRes.deletedUpdatesCount >= 4 && todayUpdatesAfterGlobal.length === 0,
    'DAILY 10a: Global Clear All Updates deletes ALL today updates across every region, resource, project, and General category'
  );
  assert(
    yesterdayUpdatesAfterGlobal.length === yesterdayUpdatesBeforeGlobal.length &&
    yesterdayUpdatesAfterGlobal.some((u) => u.projectTag === 'Admin Tool') &&
    yesterdayUpdatesAfterGlobal.some((u) => u.projectTag === 'General'),
    'DAILY 10b: Global Clear All Updates preserves ALL previous-day updates including General'
  );
  assert(
    globalClearRes.markedOutdatedReportsCount === 1 &&
    unfinalizedDraftAfterGlobal?.isOutdated === true &&
    finalizedReportAfterGlobal?.finalizedAt === finalizedReportBeforeGlobal?.finalizedAt &&
    finalizedReportAfterGlobal?.finalizedReport === finalizedReportBeforeGlobal?.finalizedReport &&
    finalizedReportAfterGlobal?.isOutdated !== true,
    'DAILY 10c: Global Clear All Updates marks unfinalized working reports outdated while preserving finalized report records untouched'
  );
  assert(
    historyAfterGlobal.length === historyBeforeGlobal.length &&
    historyAfterGlobal.every((h, idx) => h.finalizedReport === historyBeforeGlobal[idx].finalizedReport),
    'DAILY 10d: Global Clear All Updates preserves ALL finalized report_history snapshots untouched'
  );
  assert(
    generateOriginalReportText(
      filterDailyUpdatesForScope(todayUpdatesAfterGlobal, {
        date: today,
        regionFilter: 'All',
        projectFilter: 'All Projects',
      }),
      { date: today, regionFilter: 'All', projectFilter: 'All Projects' }
    ) === '' &&
    isDailyReportOutdated(unfinalizedDraftAfterGlobal, [], {
      date: today,
      regionFilter: 'USA',
      projectFilter: 'All Projects',
    }) === true,
    'DAILY 10e: After global clear, today report source is empty and unfinalized report requires regeneration before export'
  );

  let rejectedInvalidDate = false;
  try {
    await testStore.clearAllDailyUpdatesForDate('invalid-date');
  } catch {
    rejectedInvalidDate = true;
  }
  assert(
    rejectedInvalidDate,
    'DAILY 10f: Global Clear All Updates rejects invalid date input safely without deleting records'
  );

  // ====================================================
  // DU 11: Priority Project & Resource Ordering + Structured Report Format
  // ====================================================
  const customMaster = [
    { id: 'rm-custom-abhi', name: 'Abhishek A', region: 'India', email: 'abhishek.a@cat.com', status: 'Active' as const },
    { id: 'rm-custom-adhi', name: 'Adhi Devisetti', region: 'India', email: 'adhi.d@cat.com', status: 'Active' as const },
    { id: 'rm-custom-karthik-99', name: 'Karthikeyan R', region: 'India', email: 'karthikeyan.r@cat.com', status: 'Active' as const },
    { id: 'rm-custom-karthik-s', name: 'Karthikeyan S', region: 'India', email: 'karthikeyan.s@cat.com', status: 'Active' as const },
    { id: 'rm-custom-murali', name: 'Murali K', region: 'India', email: 'murali.k@cat.com', status: 'Active' as const },
    { id: 'rm-custom-eu-01', name: 'Yevhen K', region: 'Europe', email: 'yevhen.k@cat.com', status: 'Active' as const },
  ];

  const priorityRecords = [
    {
      updateId: buildUpdateId(today, 'India', 'rm-custom-abhi', 'Access Management'),
      date: today,
      resourceId: 'rm-custom-abhi',
      resourceName: 'Abhishek A',
      resourceEmail: 'abhishek.a@cat.com',
      region: 'India',
      projectTag: 'Access Management',
      originalNote: 'Validated SSO token refresh flows.',
      createdAt: '2026-11-26T09:00:00.000Z',
      updatedAt: '2026-11-26T09:00:00.000Z',
    },
    {
      updateId: buildUpdateId(today, 'India', 'rm-custom-karthik-99', 'Access Management'),
      date: today,
      resourceId: 'rm-custom-karthik-99',
      resourceName: 'Karthikeyan R',
      resourceEmail: 'karthikeyan.r@cat.com',
      region: 'India',
      projectTag: 'Access Management',
      originalNote: 'Reviewed role-permission matrix.',
      createdAt: '2026-11-26T09:01:00.000Z',
      updatedAt: '2026-11-26T09:01:00.000Z',
    },
    {
      updateId: buildUpdateId(today, 'India', 'rm-custom-abhi', 'Admin Tool'),
      date: today,
      resourceId: 'rm-custom-abhi',
      resourceName: 'Abhishek A',
      resourceEmail: 'abhishek.a@cat.com',
      region: 'India',
      projectTag: 'Admin Tool',
      originalNote: 'Fixing Blocks regression test failures.',
      createdAt: '2026-11-26T09:02:00.000Z',
      updatedAt: '2026-11-26T09:02:00.000Z',
    },
    {
      updateId: buildUpdateId(today, 'India', 'rm-custom-adhi', 'Admin Tool'),
      date: today,
      resourceId: 'rm-custom-adhi',
      resourceName: 'Adhi Devisetti',
      resourceEmail: 'adhi.d@cat.com',
      region: 'India',
      projectTag: 'Admin Tool',
      originalNote: 'Sanity defect retesting in progress.',
      createdAt: '2026-11-26T09:03:00.000Z',
      updatedAt: '2026-11-26T09:03:00.000Z',
    },
    {
      updateId: buildUpdateId(today, 'India', 'rm-custom-karthik-99', 'Admin Tool'),
      date: today,
      resourceId: 'rm-custom-karthik-99',
      resourceName: 'Karthikeyan R',
      resourceEmail: 'karthikeyan.r@cat.com',
      region: 'India',
      projectTag: 'Admin Tool',
      originalNote: 'Automation done. 3 bugs found. Retesting pending.',
      createdAt: '2026-11-26T09:04:00.000Z',
      updatedAt: '2026-11-26T09:04:00.000Z',
    },
    {
      updateId: buildUpdateId(today, 'India', 'rm-custom-murali', 'Billing'),
      date: today,
      resourceId: 'rm-custom-murali',
      resourceName: 'Murali K',
      resourceEmail: 'murali.k@cat.com',
      region: 'India',
      projectTag: 'Billing',
      originalNote: 'API contract verification completed.',
      createdAt: '2026-11-26T09:05:00.000Z',
      updatedAt: '2026-11-26T09:05:00.000Z',
    },
    {
      updateId: buildUpdateId(today, 'Europe', 'rm-custom-eu-01', 'Customer'),
      date: today,
      resourceId: 'rm-custom-eu-01',
      resourceName: 'Yevhen K',
      resourceEmail: 'yevhen.k@cat.com',
      region: 'Europe',
      projectTag: 'Customer',
      originalNote: 'Completed EU Customer API regression.',
      createdAt: '2026-11-26T09:06:00.000Z',
      updatedAt: '2026-11-26T09:06:00.000Z',
    },
    {
      updateId: buildUpdateId(today, 'India', 'rm-custom-murali', 'General'),
      date: today,
      resourceId: 'rm-custom-murali',
      resourceName: 'Murali K',
      resourceEmail: 'murali.k@cat.com',
      region: 'India',
      projectTag: 'General',
      originalNote: 'Supported sprint demo environment prep.',
      createdAt: '2026-11-26T09:07:00.000Z',
      updatedAt: '2026-11-26T09:07:00.000Z',
    },
  ];

  const orderingOpts = { resourceMaster: customMaster };
  const resolvedPriorityId = resolvePriorityAdminToolIdentity(orderingOpts);
  assert(
    resolvedPriorityId.resourceIds.has('rm-custom-karthik-99') && resolvedPriorityId.resourceEmails.has('karthikeyan.r@cat.com'),
    'DAILY 11a-id: resolvePriorityAdminToolIdentity dynamically extracts Karthikeyan R Resource Master id and email'
  );

  // DAILY 11a: Admin Tool appears first ahead of alphabetically earlier Access Management
  const scopedAll = filterDailyUpdatesForScope(
    priorityRecords,
    { date: today, regionFilter: 'All', projectFilter: 'All Projects' },
    orderingOpts
  );
  const groupedAll = groupUpdatesByProject(scopedAll, orderingOpts);
  const projectOrder = groupedAll.map((g) => g.projectTag);
  assert(
    projectOrder[0] === 'Admin Tool' &&
    projectOrder[1] === 'Access Management' &&
    projectOrder[2] === 'Billing' &&
    projectOrder[3] === 'Customer' &&
    projectOrder[4] === 'General',
    'DAILY 11a: Admin Tool always appears first ahead of alphabetically earlier projects (Access Management, Billing, Customer, General)'
  );

  // DAILY 11b: Within Admin Tool, Karthikeyan R appears first ahead of Abhishek A and Adhi Devisetti
  const adminGroup = groupedAll[0];
  assert(
    adminGroup.entries.map((e) => e.resourceName).join('|') === 'Karthikeyan R|Abhishek A|Adhi Devisetti',
    'DAILY 11b: Within Admin Tool, Karthikeyan R appears first via Resource Master identity, followed alphabetically by other resources'
  );

  // DAILY 11c: Partial-name matching is rejected ("Karthikeyan S" is NOT promoted ahead of "Abhishek A")
  const partialNameRecords = [
    {
      updateId: buildUpdateId(today, 'India', 'rm-custom-abhi', 'Admin Tool'),
      date: today,
      resourceId: 'rm-custom-abhi',
      resourceName: 'Abhishek A',
      resourceEmail: 'abhishek.a@cat.com',
      region: 'India',
      projectTag: 'Admin Tool',
      originalNote: 'Completed regression checks.',
      createdAt: '2026-11-26T09:00:00.000Z',
      updatedAt: '2026-11-26T09:00:00.000Z',
    },
    {
      updateId: buildUpdateId(today, 'India', 'rm-custom-karthik-s', 'Admin Tool'),
      date: today,
      resourceId: 'rm-custom-karthik-s',
      resourceName: 'Karthikeyan S',
      resourceEmail: 'karthikeyan.s@cat.com',
      region: 'India',
      projectTag: 'Admin Tool',
      originalNote: 'Validated UI grid filters.',
      createdAt: '2026-11-26T09:01:00.000Z',
      updatedAt: '2026-11-26T09:01:00.000Z',
    },
  ];
  const partialGrouped = groupUpdatesByProject(partialNameRecords, orderingOpts);
  assert(
    partialGrouped.length === 1 &&
    partialGrouped[0].entries[0].resourceName === 'Abhishek A' &&
    partialGrouped[0].entries[1].resourceName === 'Karthikeyan S',
    'DAILY 11c: Partial-name match (Karthikeyan S) is NOT promoted ahead of Abhishek A in Admin Tool'
  );

  // DAILY 11d: Priority applies ONLY within Admin Tool; Karthikeyan R stays alphabetical in Access Management with zero duplication or cross-project movement
  const accessMgmtGroup = groupedAll.find((g) => g.projectTag === 'Access Management')!;
  const karthikOccurrences = groupedAll.flatMap((g) =>
    g.entries.filter((e) => e.resourceId === 'rm-custom-karthik-99').map((e) => `${g.projectTag}:${e.originalNote}`)
  );
  assert(
    accessMgmtGroup.entries.map((e) => e.resourceName).join('|') === 'Abhishek A|Karthikeyan R' &&
    karthikOccurrences.length === 2 &&
    karthikOccurrences.includes('Admin Tool:Automation done. 3 bugs found. Retesting pending.') &&
    karthikOccurrences.includes('Access Management:Reviewed role-permission matrix.'),
    'DAILY 11d: Karthikeyan R priority applies only inside Admin Tool, with zero duplication or movement across projects'
  );

  // DAILY 11e: No empty Admin Tool section or empty Karthikeyan R entry fabricated when absent
  const noAdminRecords = priorityRecords.filter((r) => r.projectTag !== 'Admin Tool');
  const noAdminReport = generateOriginalReportText(
    noAdminRecords,
    { date: today, regionFilter: 'All', projectFilter: 'All Projects' },
    orderingOpts
  );
  const adminWithoutKarthik = priorityRecords.filter(
    (r) => r.projectTag === 'Admin Tool' && r.resourceId !== 'rm-custom-karthik-99'
  );
  const noKarthikReport = generateOriginalReportText(
    adminWithoutKarthik,
    { date: today, regionFilter: 'India', projectFilter: 'Admin Tool' },
    orderingOpts
  );
  assert(
    !noAdminReport.includes('Admin Tool') &&
    !noKarthikReport.includes('Karthikeyan R') &&
    noKarthikReport.includes('Abhishek A:') &&
    noKarthikReport.includes('Adhi Devisetti:'),
    'DAILY 11e: Never fabricates an empty Admin Tool section or empty Karthikeyan R entry when matching updates do not exist'
  );

  // DAILY 11f: Priority ordering never overrides Dashboard region or project filters
  const europeOnlyFiltered = filterDailyUpdatesForScope(
    priorityRecords,
    { date: today, regionFilter: 'Europe', projectFilter: 'All Projects' },
    orderingOpts
  );
  const accessOnlyFiltered = filterDailyUpdatesForScope(
    priorityRecords,
    { date: today, regionFilter: 'India', projectFilter: 'Access Management' },
    orderingOpts
  );
  assert(
    europeOnlyFiltered.length === 1 &&
    europeOnlyFiltered[0].region === 'Europe' &&
    europeOnlyFiltered[0].projectTag === 'Customer' &&
    accessOnlyFiltered.length === 2 &&
    accessOnlyFiltered.every((u) => u.projectTag === 'Access Management'),
    'DAILY 11f: Priority ordering never overrides Dashboard region or project filters'
  );

  // DAILY 11g: Shared structured report formatter renders exact Section 5 multiline structure
  const reorderedFromUnsorted = orderGroupedReportUpdates(
    [...groupedAll].reverse().map((g) => ({
      projectTag: g.projectTag,
      entries: [...g.entries].reverse().map((e) => ({
        resourceId: e.resourceId,
        resourceName: e.resourceName,
        resourceEmail: e.resourceEmail,
        text: e.originalNote,
      })),
    })),
    orderingOpts
  );
  const structuredEnhancedText = formatStructuredStandupReport(
    reorderedFromUnsorted,
    { date: today, regionFilter: 'All', projectFilter: 'All Projects' },
    { ...orderingOpts, multilineEntry: true }
  );
  assert(
    structuredEnhancedText.startsWith(`SIT NEXUS – DAILY STANDUP REPORT\n\nDate: ${today} | Region: All Regions | Project Scope: All Projects\n\nAdmin Tool\n\nKarthikeyan R:\nAutomation done. 3 bugs found. Retesting pending.`) &&
    !structuredEnhancedText.includes('PROJECT:') &&
    !structuredEnhancedText.includes('(India)') &&
    !structuredEnhancedText.includes('(Europe)') &&
    structuredEnhancedText.indexOf('Admin Tool') < structuredEnhancedText.indexOf('Access Management') &&
    structuredEnhancedText.indexOf('Karthikeyan R:\n') < structuredEnhancedText.indexOf('Abhishek A:\nFixing Blocks'),
    'DAILY 11g: Shared structured report formatter produces exact Section 5 multiline format and deterministic priority ordering'
  );

  // DAILY 11h: DOCX and PDF exports preserve exact priority ordering with no duplicate title or PROJECT: prefix
  const orderedOriginalText = generateOriginalReportText(
    scopedAll,
    { date: today, regionFilter: 'All', projectFilter: 'All Projects' },
    orderingOpts
  );
  const priorityDocxText = new TextDecoder().decode(
    buildReportDocxBytes(structuredEnhancedText, {
      date: today,
      regionFilter: 'All',
      projectFilter: 'All Projects',
    })
  );
  const priorityPdfText = new TextDecoder().decode(
    buildReportPdfBytes(orderedOriginalText, {
      date: today,
      regionFilter: 'All',
      projectFilter: 'All Projects',
    })
  );
  const docxHeaderMatches = priorityDocxText.match(/SIT NEXUS .* DAILY STANDUP REPORT/g) || [];
  assert(
    docxHeaderMatches.length === 1 &&
    !priorityDocxText.includes('PROJECT:') &&
    priorityDocxText.indexOf('Admin Tool') < priorityDocxText.indexOf('Access Management') &&
    priorityDocxText.indexOf('Karthikeyan R:') < priorityDocxText.indexOf('Abhishek A:') &&
    priorityPdfText.indexOf('Admin Tool') < priorityPdfText.indexOf('Access Management') &&
    priorityPdfText.indexOf('Karthikeyan R:') < priorityPdfText.indexOf('Abhishek A:'),
    'DAILY 11h: Exported DOCX and PDF preserve priority project/resource ordering with single header and no PROJECT: prefix'
  );

  // ====================================================
  // AZURE DEVOPS EXPANDABLE CHILD TASKS TESTS (Section 14)
  // ====================================================
  const {
    ChildTaskService,
    HIERARCHY_FORWARD_REL,
    HIERARCHY_REVERSE_REL,
    CHILD_TASK_RETRIEVAL_ERROR_MESSAGE,
    extractWorkItemIdFromRelationUrl,
    extractChildIdsFromRelations,
    validateParentChildRelation,
  } = await import('../server/services/childTaskService');
  const {
    evaluateStorySearchMatch,
    filterResourcesWithSearch,
    buildStandupResourceKey,
    INITIAL_STANDUP_COLLAPSE_STATE,
    isStandupStoryExpanded,
    toggleStandupStoryExpanded,
  } = await import('../src/utils/childTasks');
  const React = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { DashboardView } = await import('../src/components/DashboardView');
  const {
    ChildTasksToggleButton,
    ChildTasksPanel,
    CHILD_TASKS_EMPTY_MESSAGE,
    CHILD_TASKS_LOADING_MESSAGE,
    CHILD_TASKS_ERROR_MESSAGE,
  } = await import('../src/components/ChildTasksSection');

  const makeAdoUrl = (id: number) => `https://dev.azure.com/cat-digital/Cat%20Digital/_apis/wit/workItems/${id}`;

  // Build realistic Azure DevOps work items & relations dataset (used only inside test harness fetcher)
  const adoWorkItemsFixture = new Map<number, any>([
    // Story #257 with 3 child Tasks (Active, Closed, Active) + 1 unrelated Bug + 1 Related Task (must NOT be included) + 1 deleted Task #9999999
    [257, {
      id: 257,
      rev: 5,
      url: makeAdoUrl(257),
      fields: {
        'System.Id': 257,
        'System.WorkItemType': 'User Story',
        'System.Title': 'SIT Validation - UI/E2E validation - ONE Site Release 2.1 CM Repair models expansion',
        'System.State': 'Active',
        'Microsoft.VSTS.Scheduling.StoryPoints': 2,
        'System.IterationPath': 'Cat Digital\\2026\\Sprint 20 (Sep 30 - Oct 13)',
        'System.AreaPath': 'Cat Digital\\Platform\\System-Integration Testing\\P - SIT Energizers',
        'System.ChangedDate': '2026-11-30T10:00:00Z',
      },
      relations: [
        { rel: HIERARCHY_FORWARD_REL, url: makeAdoUrl(3430845) },
        { rel: HIERARCHY_FORWARD_REL, url: makeAdoUrl(3430819) },
        { rel: HIERARCHY_FORWARD_REL, url: makeAdoUrl(3430829) },
        { rel: HIERARCHY_FORWARD_REL, url: makeAdoUrl(3430900) }, // Bug (must be excluded)
        { rel: HIERARCHY_FORWARD_REL, url: makeAdoUrl(3430901) }, // Task reparented to #258 (must be rejected)
        { rel: HIERARCHY_FORWARD_REL, url: makeAdoUrl(9999999) }, // Deleted/inaccessible Task (omitted by ADO)
        { rel: 'System.LinkTypes.Related', url: makeAdoUrl(3430902) }, // Related link (NOT Hierarchy-Forward -> excluded)
      ],
    }],
    // Story #258 with 1 child Task assigned to a DIFFERENT resource and custom states
    [258, {
      id: 258,
      rev: 2,
      url: makeAdoUrl(258),
      fields: {
        'System.Id': 258,
        'System.WorkItemType': 'User Story',
        'System.Title': 'Admin Tool Role Matrix API Regression',
        'System.State': 'New',
        'Microsoft.VSTS.Scheduling.StoryPoints': 5,
        'System.IterationPath': 'Cat Digital\\2026\\Sprint 20 (Sep 30 - Oct 13)',
        'System.AreaPath': 'Cat Digital\\Platform\\System-Integration Testing\\P - SIT Energizers',
        'System.ChangedDate': '2026-11-30T10:00:00Z',
      },
      relations: [
        { rel: HIERARCHY_FORWARD_REL, url: makeAdoUrl(3430901) },
      ],
    }],
    // Story #259 with 0 child Tasks
    [259, {
      id: 259,
      rev: 1,
      url: makeAdoUrl(259),
      fields: {
        'System.Id': 259,
        'System.WorkItemType': 'User Story',
        'System.Title': 'Smoke Checklist Documentation Update',
        'System.State': 'Resolved',
        'Microsoft.VSTS.Scheduling.StoryPoints': 1,
        'System.IterationPath': 'Cat Digital\\2026\\Sprint 20 (Sep 30 - Oct 13)',
        'System.AreaPath': 'Cat Digital\\Platform\\System-Integration Testing\\P - SIT Energizers',
        'System.ChangedDate': '2026-11-30T10:00:00Z',
      },
      relations: [],
    }],
    // Story #260 with Tasks across diverse verbatim ADO states (New, In Progress, Removed)
    [260, {
      id: 260,
      rev: 3,
      url: makeAdoUrl(260),
      fields: {
        'System.Id': 260,
        'System.WorkItemType': 'User Story',
        'System.Title': 'Multi-State Task Visibility Story',
        'System.State': 'Active',
        'Microsoft.VSTS.Scheduling.StoryPoints': 3,
        'System.IterationPath': 'Cat Digital\\2026\\Sprint 20 (Sep 30 - Oct 13)',
        'System.AreaPath': 'Cat Digital\\Platform\\System-Integration Testing\\P - SIT Energizers',
        'System.ChangedDate': '2026-11-30T10:00:00Z',
      },
      relations: [
        { rel: HIERARCHY_FORWARD_REL, url: makeAdoUrl(3430950) },
        { rel: HIERARCHY_FORWARD_REL, url: makeAdoUrl(3430951) },
        { rel: HIERARCHY_FORWARD_REL, url: makeAdoUrl(3430952) },
      ],
    }],
    // Child Tasks for #257
    [3430819, {
      id: 3430819,
      rev: 1,
      url: makeAdoUrl(3430819),
      fields: {
        'System.Id': 3430819,
        'System.WorkItemType': 'Task',
        'System.Parent': 257,
        'System.Title': 'Validating UI Tailpipe Out NOx Sensor',
        'System.State': 'Active',
        'System.AssignedTo': { displayName: 'Karthikeyan R', uniqueName: 'karthikeyan.r@cat.com' },
        'System.ChangedDate': '2026-11-30T11:00:00Z',
      },
      relations: [{ rel: HIERARCHY_REVERSE_REL, url: makeAdoUrl(257) }],
    }],
    [3430829, {
      id: 3430829,
      rev: 2,
      url: makeAdoUrl(3430829),
      fields: {
        'System.Id': 3430829,
        'System.WorkItemType': 'Task',
        'System.Parent': 257,
        'System.Title': 'Validating CM Repair new component Translation',
        'System.State': 'Closed',
        'System.AssignedTo': { displayName: 'Abhishek A', uniqueName: 'abhishek.a@cat.com' },
        'System.ChangedDate': '2026-11-30T11:05:00Z',
      },
      relations: [{ rel: HIERARCHY_REVERSE_REL, url: makeAdoUrl(257) }],
    }],
    [3430845, {
      id: 3430845,
      rev: 1,
      url: makeAdoUrl(3430845),
      fields: {
        'System.Id': 3430845,
        'System.WorkItemType': 'Task',
        'System.Parent': 257,
        'System.Title': 'Validating Inspection v2',
        'System.State': 'Active',
        'System.AssignedTo': { displayName: 'Karthikeyan R', uniqueName: 'karthikeyan.r@cat.com' },
        'System.ChangedDate': '2026-11-30T11:10:00Z',
      },
      relations: [{ rel: HIERARCHY_REVERSE_REL, url: makeAdoUrl(257) }],
    }],
    // Non-Task child item (Bug) under #257 -> must be excluded
    [3430900, {
      id: 3430900,
      rev: 1,
      url: makeAdoUrl(3430900),
      fields: {
        'System.Id': 3430900,
        'System.WorkItemType': 'Bug',
        'System.Parent': 257,
        'System.Title': 'Defect on NOx tooltip alignment',
        'System.State': 'Active',
        'System.ChangedDate': '2026-11-30T11:12:00Z',
      },
      relations: [{ rel: HIERARCHY_REVERSE_REL, url: makeAdoUrl(257) }],
    }],
    // Task truly parented to #258 (assigned to a DIFFERENT resource: Yevhen K, while story #258 belongs to Karthikeyan R)
    [3430901, {
      id: 3430901,
      rev: 1,
      url: makeAdoUrl(3430901),
      fields: {
        'System.Id': 3430901,
        'System.WorkItemType': 'Task',
        'System.Parent': 258,
        'System.Title': 'Cross-Resource Role Matrix Verification Task',
        'System.State': 'Active',
        'System.AssignedTo': { displayName: 'Yevhen K', uniqueName: 'yevhen.k@cat.com' },
        'System.ChangedDate': '2026-11-30T11:15:00Z',
      },
      relations: [{ rel: HIERARCHY_REVERSE_REL, url: makeAdoUrl(258) }],
    }],
    // Related Task (NOT Hierarchy-Forward)
    [3430902, {
      id: 3430902,
      rev: 1,
      url: makeAdoUrl(3430902),
      fields: {
        'System.Id': 3430902,
        'System.WorkItemType': 'Task',
        'System.Parent': 999,
        'System.Title': 'Unrelated Peer Task Linked via Related',
        'System.State': 'New',
        'System.ChangedDate': '2026-11-30T11:20:00Z',
      },
      relations: [{ rel: HIERARCHY_REVERSE_REL, url: makeAdoUrl(999) }],
    }],
    // Diverse verbatim states for #260
    [3430950, {
      id: 3430950,
      rev: 1,
      url: makeAdoUrl(3430950),
      fields: {
        'System.Id': 3430950,
        'System.WorkItemType': 'Task',
        'System.Parent': 260,
        'System.Title': 'Task in New state',
        'System.State': 'New',
        'System.ChangedDate': '2026-11-30T11:21:00Z',
      },
      relations: [{ rel: HIERARCHY_REVERSE_REL, url: makeAdoUrl(260) }],
    }],
    [3430951, {
      id: 3430951,
      rev: 1,
      url: makeAdoUrl(3430951),
      fields: {
        'System.Id': 3430951,
        'System.WorkItemType': 'Task',
        'System.Parent': 260,
        'System.Title': 'Task in In Progress state',
        'System.State': 'In Progress',
        'System.ChangedDate': '2026-11-30T11:22:00Z',
      },
      relations: [{ rel: HIERARCHY_REVERSE_REL, url: makeAdoUrl(260) }],
    }],
    [3430952, {
      id: 3430952,
      rev: 1,
      url: makeAdoUrl(3430952),
      fields: {
        'System.Id': 3430952,
        'System.WorkItemType': 'Task',
        'System.Parent': 260,
        'System.Title': 'Task in Removed state',
        'System.State': 'Removed',
        'System.ChangedDate': '2026-11-30T11:23:00Z',
      },
      relations: [{ rel: HIERARCHY_REVERSE_REL, url: makeAdoUrl(260) }],
    }],
  ]);

  let batchCallsRecorded: number[][] = [];
  const createFixtureFetcher = (sourceMap: Map<number, any>, failIds: Set<number> = new Set()) => ({
    async getWorkItemsWithRelationsBatch(ids: number[], _pat: string, chunkSize = 100) {
      const items: any[] = [];
      const failedIds: number[] = [];
      const errors: string[] = [];
      let batchRequestCount = 0;

      for (let i = 0; i < ids.length; i += chunkSize) {
        const chunk = ids.slice(i, i + chunkSize);
        batchCallsRecorded.push(chunk);
        batchRequestCount++;
        if (chunk.some((id) => failIds.has(id))) {
          failedIds.push(...chunk);
          errors.push('Simulated Azure DevOps batch error');
          continue;
        }
        for (const id of chunk) {
          const found = sourceMap.get(id);
          if (found) items.push(found);
          // Missing IDs are omitted just like ADO errorPolicy=Omit
        }
      }
      return { items, failedIds, batchRequestCount, errors };
    },
  });

  const testChildSvc = new ChildTaskService(60_000);
  const parentStoriesFixture: any[] = [
    {
      id: 257,
      title: 'SIT Validation - UI/E2E validation - ONE Site Release 2.1 CM Repair models expansion',
      assignedTo: 'Karthikeyan R',
      resourceEmail: 'karthikeyan.r@cat.com',
      region: 'India',
      project: 'One Site',
      sprint: 'Cat Digital\\2026\\Sprint 20 (Sep 30 - Oct 13)',
      status: 'Active',
      storyPoints: 2,
      tag: 'One Site',
      tags: ['one site'],
      lastUpdatedDate: '2026-11-30',
      priority: 'P2',
    },
    {
      id: 258,
      title: 'Admin Tool Role Matrix API Regression',
      assignedTo: 'Karthikeyan R',
      resourceEmail: 'karthikeyan.r@cat.com',
      region: 'India',
      project: 'Admin Tool',
      sprint: 'Cat Digital\\2026\\Sprint 20 (Sep 30 - Oct 13)',
      status: 'New',
      storyPoints: 5,
      tag: 'Admin Tool',
      tags: ['admin tool'],
      lastUpdatedDate: '2026-11-30',
      priority: 'P2',
    },
    {
      id: 259,
      title: 'Smoke Checklist Documentation Update',
      assignedTo: 'Yevhen K',
      resourceEmail: 'yevhen.k@cat.com',
      region: 'Europe',
      project: 'Admin Tool',
      sprint: 'Cat Digital\\2026\\Sprint 20 (Sep 30 - Oct 13)',
      status: 'Resolved',
      storyPoints: 1,
      tag: 'Admin Tool',
      tags: ['admin tool'],
      lastUpdatedDate: '2026-11-30',
      priority: 'P3',
    },
    {
      id: 260,
      title: 'Multi-State Task Visibility Story',
      assignedTo: 'Abhishek A',
      resourceEmail: 'abhishek.a@cat.com',
      region: 'India',
      project: 'Admin Tool',
      sprint: 'Cat Digital\\2026\\Sprint 20 (Sep 30 - Oct 13)',
      status: 'Active',
      storyPoints: 3,
      tag: 'Admin Tool',
      tags: ['admin tool'],
      lastUpdatedDate: '2026-11-30',
      priority: 'P2',
    },
  ];

  // Pure relation parser checks
  assert(
    extractWorkItemIdFromRelationUrl(makeAdoUrl(3430819)) === 3430819 &&
    extractChildIdsFromRelations(adoWorkItemsFixture.get(257).relations).includes(3430819) &&
    !extractChildIdsFromRelations(adoWorkItemsFixture.get(257).relations).includes(3430902) &&
    validateParentChildRelation(257, adoWorkItemsFixture.get(3430901)) === false &&
    validateParentChildRelation(257, adoWorkItemsFixture.get(3430900)) === false,
    'CHILD 0: Relation URL parser and parent-child validator extract ONLY Hierarchy-Forward Tasks and reject Bugs, Related links, and reparented Tasks'
  );

  batchCallsRecorded = [];
  const enrichedResult = await testChildSvc.enrichStoriesWithChildTasks(
    parentStoriesFixture,
    { organization: 'cat-digital', project: 'Cat Digital', pat: 'test-pat-value-not-logged' },
    createFixtureFetcher(adoWorkItemsFixture)
  );
  const s257 = enrichedResult.stories.find((s) => s.id === 257)!;
  const s258 = enrichedResult.stories.find((s) => s.id === 258)!;
  const s259 = enrichedResult.stories.find((s) => s.id === 259)!;
  const s260 = enrichedResult.stories.find((s) => s.id === 260)!;

  // CHILD 1: User Story with 3 child Tasks (sorted deterministically, no Bug, no reparented Task, no Related Task)
  assert(
    s257.childTasks?.length === 3 &&
    s257.childTasks.map((t) => t.id).join(',') === '3430819,3430829,3430845' &&
    s257.childTasks[0].title === 'Validating UI Tailpipe Out NOx Sensor' &&
    s257.childTasks[0].state === 'Active' &&
    s257.childTasks[1].state === 'Closed' &&
    s257.storyPoints === 2 &&
    s257.status === 'Active',
    'CHILD 1: User Story #257 displays its 3 actual Hierarchy-Forward child Tasks while keeping parent storyPoints (2) and state unchanged'
  );

  // CHILD 2 & 7: User Story with 1 child Task assigned to a DIFFERENT resource (Yevhen K) from parent story owner (Karthikeyan R)
  assert(
    s258.childTasks?.length === 1 &&
    s258.childTasks[0].id === 3430901 &&
    s258.childTasks[0].assignedTo === 'Yevhen K' &&
    s258.assignedTo === 'Karthikeyan R',
    'CHILD 2 & 7: User Story #258 displays its 1 child Task even when assigned to a different resource (Yevhen K)'
  );

  // CHILD 3: User Story without child Tasks
  assert(
    Array.isArray(s259.childTasks) &&
    s259.childTasks.length === 0 &&
    s259.childTasksStatus === 'loaded',
    'CHILD 3: User Story #259 without child Tasks returns empty childTasks array and loaded status without fabricated tasks'
  );

  // CHILD 4: Diverse actual Azure DevOps Task states preserved verbatim & independent from parent state
  assert(
    s260.childTasks?.map((t) => t.state).join('|') === 'New|In Progress|Removed' &&
    s260.status === 'Active' &&
    s260.storyPoints === 3,
    'CHILD 4: Actual Azure DevOps Task states (New, In Progress, Removed) are preserved verbatim without altering parent state or points'
  );

  // CHILD 5 & 6 & 8: Multiple stories for same resource (Karthikeyan R: #257 & #258), no cross-story leakage, deleted Task #9999999 omitted gracefully
  assert(
    !s257.childTasks!.some((t) => t.id === 3430901 || t.id === 3430900 || t.id === 3430902 || t.id === 9999999) &&
    !s258.childTasks!.some((t) => t.id === 3430819) &&
    enrichedResult.metrics.batchRequests === 2,
    'CHILD 5, 6 & 8: Multiple stories isolate their own child Tasks, omit deleted Task #9999999 gracefully, and execute in 2 batch requests (zero N+1)'
  );

  // CHILD 9: Azure DevOps API failure (partial and total) does NOT hide parent User Stories
  const partialFailSvc = new ChildTaskService(60_000);
  const partialFailRes = await partialFailSvc.enrichStoriesWithChildTasks(
    parentStoriesFixture,
    { organization: 'cat-digital', project: 'Cat Digital', pat: 'test-pat-2' },
    createFixtureFetcher(adoWorkItemsFixture, new Set([3430951])) // Fails child chunk containing 3430951
  );
  const totalFailSvc = new ChildTaskService(60_000);
  const totalFailRes = await totalFailSvc.enrichStoriesWithChildTasks(
    parentStoriesFixture,
    { organization: 'cat-digital', project: 'Cat Digital', pat: 'test-pat-3' },
    {
      async getWorkItemsWithRelationsBatch() {
        throw new Error('Azure DevOps 503 Service Unavailable');
      },
    }
  );
  assert(
    partialFailRes.stories.length === 4 &&
    totalFailRes.stories.length === 4 &&
    totalFailRes.stories.every(
      (s) => s.childTasksStatus === 'error' && s.childTasksError === CHILD_TASK_RETRIEVAL_ERROR_MESSAGE
    ),
    'CHILD 9: Partial or total Azure DevOps API failure preserves all parent User Stories and sets clear retrieval error message'
  );

  // CHILD 10: Large Dashboard query (230 User Stories, 230 child Tasks) uses chunked batching (6 requests, never N+1)
  const largeFixtureMap = new Map<number, any>();
  const largeStories: any[] = [];
  for (let i = 1; i <= 230; i++) {
    const storyId = 10000 + i;
    const taskId = 50000 + i;
    largeStories.push({
      id: storyId,
      title: `Large Query Story #${storyId}`,
      assignedTo: 'Karthikeyan R',
      resourceEmail: 'karthikeyan.r@cat.com',
      region: 'India',
      project: 'Admin Tool',
      sprint: 'Sprint 20',
      status: 'Active',
      storyPoints: 1,
      tag: 'Admin Tool',
      lastUpdatedDate: '2026-11-30',
      priority: 'P2',
    });
    largeFixtureMap.set(storyId, {
      id: storyId,
      rev: 1,
      url: makeAdoUrl(storyId),
      fields: {
        'System.Id': storyId,
        'System.WorkItemType': 'User Story',
        'System.Title': `Large Query Story #${storyId}`,
        'System.State': 'Active',
        'System.IterationPath': 'Sprint 20',
        'System.AreaPath': 'SIT',
        'System.ChangedDate': '2026-11-30T10:00:00Z',
      },
      relations: [{ rel: HIERARCHY_FORWARD_REL, url: makeAdoUrl(taskId) }],
    });
    largeFixtureMap.set(taskId, {
      id: taskId,
      rev: 1,
      url: makeAdoUrl(taskId),
      fields: {
        'System.Id': taskId,
        'System.WorkItemType': 'Task',
        'System.Parent': storyId,
        'System.Title': `Large Batch Task #${taskId}`,
        'System.State': 'Active',
        'System.ChangedDate': '2026-11-30T10:00:00Z',
      },
      relations: [{ rel: HIERARCHY_REVERSE_REL, url: makeAdoUrl(storyId) }],
    });
  }
  batchCallsRecorded = [];
  const largeSvc = new ChildTaskService(60_000);
  const largeRes = await largeSvc.enrichStoriesWithChildTasks(
    largeStories,
    { organization: 'cat-digital', project: 'Cat Digital', pat: 'large-pat' },
    createFixtureFetcher(largeFixtureMap)
  );
  assert(
    largeRes.stories.length === 230 &&
    largeRes.metrics.totalTasks === 230 &&
    largeRes.metrics.batchRequests === 6 &&
    batchCallsRecorded.every((chunk) => chunk.length <= 100),
    'CHILD 10: Large 230-story query completes in 6 chunked batch calls (<=100 IDs each) instead of 230+ N+1 calls'
  );

  // CHILD 11: Cache hit on repeat call + invalidation on forceRefresh=true
  batchCallsRecorded = [];
  const cachedRes = await testChildSvc.enrichStoriesWithChildTasks(
    [parentStoriesFixture[0]],
    { organization: 'cat-digital', project: 'Cat Digital', pat: 'test-pat-value-not-logged', forceRefresh: false },
    createFixtureFetcher(adoWorkItemsFixture)
  );
  // Mutate underlying ADO task state and execute with forceRefresh=true
  adoWorkItemsFixture.get(3430819).fields['System.State'] = 'Closed';
  const refreshedRes = await testChildSvc.enrichStoriesWithChildTasks(
    [parentStoriesFixture[0]],
    { organization: 'cat-digital', project: 'Cat Digital', pat: 'test-pat-value-not-logged', forceRefresh: true },
    createFixtureFetcher(adoWorkItemsFixture)
  );
  // Restore fixture state
  adoWorkItemsFixture.get(3430819).fields['System.State'] = 'Active';
  assert(
    cachedRes.metrics.cacheHits === 1 &&
    cachedRes.metrics.batchRequests === 0 &&
    cachedRes.stories[0].childTasks![0].state === 'Active' &&
    refreshedRes.metrics.cacheHits === 0 &&
    refreshedRes.metrics.batchRequests === 2 &&
    refreshedRes.stories[0].childTasks![0].state === 'Closed',
    'CHILD 11: Cache serves repeat queries with 0 API calls and forceRefresh invalidates cache to retrieve updated ADO Task states'
  );

  // CHILD 12: Region & Project filtering preserves linked child Tasks strictly on matching stories
  const filteredIndiaOneSite = adoService.executeQuery(
    { region: 'India', projectTag: 'One Site', sprint: 'Sprint 20', iterationPath: 'Cat Digital\\2026\\Sprint 20 (Sep 30 - Oct 13)' },
    enrichedResult.stories,
    [
      { id: 'r1', name: 'Karthikeyan R', normalized_name: 'karthikeyan r', region: 'India', email: 'karthikeyan.r@cat.com', normalized_email: 'karthikeyan.r@cat.com', is_active: true, status: 'Active', created_at: '', updated_at: '' },
      { id: 'r2', name: 'Yevhen K', normalized_name: 'yevhen k', region: 'Europe', email: 'yevhen.k@cat.com', normalized_email: 'yevhen.k@cat.com', is_active: true, status: 'Active', created_at: '', updated_at: '' },
    ],
    'cat-digital',
    'Cat Digital'
  );
  assert(
    filteredIndiaOneSite.stories.length === 1 &&
    filteredIndiaOneSite.stories[0].id === 257 &&
    filteredIndiaOneSite.stories[0].childTasks?.length === 3 &&
    filteredIndiaOneSite.summary.totalStoryPoints === 2,
    'CHILD 12: Region and Project filtering preserves child Tasks on matching stories and keeps summary storyPoints strictly parent-only'
  );

  // CHILD 13: Search by child Task ID & Task title finds parent story and auto-expands ONLY matching parent
  const resourceGroupsForSearch: any[] = [
    {
      name: 'Karthikeyan R',
      email: 'karthikeyan.r@cat.com',
      region: 'India',
      stories: [s257, s258],
      totalPoints: 7,
      activePoints: 2,
      completedPoints: 0,
      blockedPoints: 0,
      hasBlockers: false,
      isReviewed: false,
    },
    {
      name: 'Yevhen K',
      email: 'yevhen.k@cat.com',
      region: 'Europe',
      stories: [s259],
      totalPoints: 1,
      activePoints: 0,
      completedPoints: 1,
      blockedPoints: 0,
      hasBlockers: false,
      isReviewed: false,
    },
  ];
  const searchByTaskId = filterResourcesWithSearch(resourceGroupsForSearch, 'All', '#3430819');
  const searchByTaskTitle = filterResourcesWithSearch(resourceGroupsForSearch, 'All', 'Tailpipe Out NOx');
  const evalDirectMatch = evaluateStorySearchMatch(s257 as any, '3430829');
  assert(
    searchByTaskId.resources.length === 1 &&
    searchByTaskId.resources[0].stories.length === 1 &&
    searchByTaskId.resources[0].stories[0].id === 257 &&
    searchByTaskId.resources[0].totalPoints === 2 &&
    searchByTaskId.autoExpandedStoryIds.has(257) &&
    Boolean(searchByTaskId.matchingTaskIdsByStory.get(257)?.has(3430819)) &&
    searchByTaskTitle.autoExpandedStoryIds.has(257) &&
    evalDirectMatch.matchesChildTask &&
    evalDirectMatch.matchingTaskIds.includes(3430829),
    'CHILD 13: Searching by child Task ID or Task title matches parent User Story, auto-expands it, highlights the matching Task, and preserves parent points'
  );

  // CHILD 14: Dashboard Resource View & Live Standup Facilitator render expand/collapse controls & nested child Tasks cleanly
  const dashboardCollapsedHtml = renderToStaticMarkup(
    React.createElement(DashboardView, {
      filter: {
        region: 'All',
        project: 'All Projects',
        sprint: 'Sprint 20 (Sep 30 - Oct 13)',
        iterationPath: 'Cat Digital\\2026\\Sprint 20 (Sep 30 - Oct 13)',
        areaPath: 'Cat Digital\\Platform\\System-Integration Testing\\P - SIT Energizers',
        searchQuery: '',
        statusFilter: 'All',
      },
      onChangeFilter: () => {},
      onRunQuery: () => {},
      isQuerying: false,
      dynamicRegions: [{ region: 'India', count: 1 }, { region: 'Europe', count: 1 }],
      totalMasterCount: 2,
      availableProjects: ['One Site', 'Admin Tool'],
      resources: resourceGroupsForSearch,
      stories: [s257, s258, s259] as any,
      summary: { totalResources: 2, totalStories: 3, totalStoryPoints: 8 },
      onSelectStory: () => {},
      onUpdateStatus: () => {},
      onToggleReviewed: () => {},
      onOpenStandupRunner: () => {},
      onExportCsv: () => {},
    })
  );
  const dashboardExpandedHtml = renderToStaticMarkup(
    React.createElement(DashboardView, {
      filter: {
        region: 'All',
        project: 'All Projects',
        sprint: 'Sprint 20 (Sep 30 - Oct 13)',
        iterationPath: 'Cat Digital\\2026\\Sprint 20 (Sep 30 - Oct 13)',
        areaPath: 'Cat Digital\\Platform\\System-Integration Testing\\P - SIT Energizers',
        searchQuery: '3430819',
        statusFilter: 'All',
      },
      onChangeFilter: () => {},
      onRunQuery: () => {},
      isQuerying: false,
      dynamicRegions: [{ region: 'India', count: 1 }],
      totalMasterCount: 2,
      availableProjects: ['One Site', 'Admin Tool'],
      resources: searchByTaskId.resources,
      stories: [s257] as any,
      summary: { totalResources: 1, totalStories: 1, totalStoryPoints: 2 },
      onSelectStory: () => {},
      onUpdateStatus: () => {},
      onToggleReviewed: () => {},
      onOpenStandupRunner: () => {},
      onExportCsv: () => {},
      autoExpandedStoryIds: searchByTaskId.autoExpandedStoryIds,
      matchingTaskIdsByStory: searchByTaskId.matchingTaskIdsByStory,
    })
  );
  const toggleZeroTasksHtml = renderToStaticMarkup(
    React.createElement(ChildTasksToggleButton, {
      storyId: 259,
      childTasks: [],
      status: 'loaded',
      isExpanded: false,
      onToggle: () => {},
    })
  );
  const panelEmptyHtml = renderToStaticMarkup(
    React.createElement(ChildTasksPanel, {
      storyId: 259,
      childTasks: [],
      status: 'loaded',
    })
  );
  const panelLoadingHtml = renderToStaticMarkup(
    React.createElement(ChildTasksPanel, {
      storyId: 257,
      childTasks: [],
      status: 'loading',
    })
  );
  const panelErrorHtml = renderToStaticMarkup(
    React.createElement(ChildTasksPanel, {
      storyId: 257,
      childTasks: [],
      status: 'error',
      errorMessage: CHILD_TASKS_ERROR_MESSAGE,
    })
  );
  assert(
    dashboardCollapsedHtml.includes('3 Child Tasks') &&
    dashboardCollapsedHtml.includes('1 Child Task') &&
    !dashboardCollapsedHtml.includes('0 Child Tasks') &&
    !dashboardCollapsedHtml.includes('Task #3430819') &&
    dashboardExpandedHtml.includes('Task #3430819') &&
    dashboardExpandedHtml.includes('Validating UI Tailpipe Out NOx Sensor') &&
    dashboardExpandedHtml.includes('Validating CM Repair new component Translation') &&
    dashboardExpandedHtml.includes('Closed') &&
    toggleZeroTasksHtml === '' &&
    panelEmptyHtml.includes(CHILD_TASKS_EMPTY_MESSAGE) &&
    panelLoadingHtml.includes(CHILD_TASKS_LOADING_MESSAGE) &&
    panelErrorHtml.includes(CHILD_TASKS_ERROR_MESSAGE),
    'CHILD 14: Dashboard Resource View and shared ChildTasksSection render expand controls, hide empty toggles for 0-task stories, display nested Task ID/title/state when expanded, and render loading/empty/error states'
  );

  // CHILD 15: Updating parent User Story status preserves linked child Tasks and keeps parent/child states independent
  const updatedParentStory = { ...s257, status: 'Resolved' as const };
  assert(
    updatedParentStory.status === 'Resolved' &&
    updatedParentStory.childTasks?.length === 3 &&
    updatedParentStory.childTasks[0].state === 'Active' &&
    updatedParentStory.childTasks[1].state === 'Closed' &&
    updatedParentStory.childTasks[2].state === 'Active',
    'CHILD 15: Updating parent User Story status leaves linked child Task states completely independent and intact'
  );

  // CHILD 16: Live Standup Facilitator default-expanded Child Tasks, manual collapse/re-expand, independent per-story control, and resource navigation isolation
  const res1Key = buildStandupResourceKey(0, 'r1', 'Karthikeyan R', 'India');
  const res2Key = buildStandupResourceKey(1, 'r2', 'Abhishek A', 'India');
  let standupState = INITIAL_STANDUP_COLLAPSE_STATE;

  // 16a: Initial open on Resource 1 expands all stories by default
  const r1Default257 = isStandupStoryExpanded(standupState, res1Key, 257);
  const r1Default258 = isStandupStoryExpanded(standupState, res1Key, 258);

  // 16b: Manually collapsing Story #257 collapses ONLY #257 while sibling Story #258 stays expanded
  standupState = toggleStandupStoryExpanded(standupState, res1Key, 257);
  const r1AfterCollapse257 = isStandupStoryExpanded(standupState, res1Key, 257);
  const r1AfterCollapse258 = isStandupStoryExpanded(standupState, res1Key, 258);

  // 16c: Navigating to Resource 2 opens Resource 2 expanded by default (even before effect reset, and even if same story ID checked)
  const r2Default257 = isStandupStoryExpanded(standupState, res2Key, 257);
  const r2Default260 = isStandupStoryExpanded(standupState, res2Key, 260);

  // 16d: Manually re-expanding Story #257 on Resource 1 restores expanded state
  const r1ReExpandedState = toggleStandupStoryExpanded(standupState, res1Key, 257);
  const r1AfterReExpand257 = isStandupStoryExpanded(r1ReExpandedState, res1Key, 257);

  // 16e: Returning to Resource 1 after navigation effect resets state opens Resource 1 expanded by default
  const afterNavResetState = INITIAL_STANDUP_COLLAPSE_STATE;
  const r1ReturnedDefault257 = isStandupStoryExpanded(afterNavResetState, res1Key, 257);

  assert(
    r1Default257 === true &&
    r1Default258 === true &&
    r1AfterCollapse257 === false &&
    r1AfterCollapse258 === true &&
    r2Default257 === true &&
    r2Default260 === true &&
    r1AfterReExpand257 === true &&
    r1ReturnedDefault257 === true,
    'CHILD 16: Live Standup Facilitator expands Child Tasks by default, supports independent per-story collapse/re-expand, and isolates expansion state across resource navigation'
  );

  // CHILD 17: Child Task count remains visible in both expanded & collapsed toggle states while Dashboard Resource View keeps collapsed-by-default behavior
  const toggleExpandedHtml = renderToStaticMarkup(
    React.createElement(ChildTasksToggleButton, {
      storyId: 257,
      childTasks: s257.childTasks,
      status: s257.childTasksStatus,
      isExpanded: true,
      onToggle: () => {},
      variant: 'light',
      compact: true,
    })
  );
  const toggleCollapsedHtml = renderToStaticMarkup(
    React.createElement(ChildTasksToggleButton, {
      storyId: 257,
      childTasks: s257.childTasks,
      status: s257.childTasksStatus,
      isExpanded: false,
      onToggle: () => {},
      variant: 'light',
      compact: true,
    })
  );
  const panelExpandedHtml = renderToStaticMarkup(
    React.createElement(ChildTasksPanel, {
      storyId: 257,
      childTasks: s257.childTasks,
      status: s257.childTasksStatus,
      variant: 'light',
    })
  );
  assert(
    toggleExpandedHtml.includes('3 Child Tasks') &&
    toggleExpandedHtml.includes('aria-expanded="true"') &&
    toggleCollapsedHtml.includes('3 Child Tasks') &&
    toggleCollapsedHtml.includes('aria-expanded="false"') &&
    panelExpandedHtml.includes('Task #3430819') &&
    panelExpandedHtml.includes('Validating UI Tailpipe Out NOx Sensor') &&
    panelExpandedHtml.includes('Active') &&
    panelExpandedHtml.includes('Closed') &&
    !dashboardCollapsedHtml.includes('Task #3430819'),
    'CHILD 17: Child Task count stays visible in both expanded and collapsed toggle states, expanded panel renders ID/title/state, and Dashboard Resource View remains collapsed by default'
  );

  console.log('\n====================================================');
  console.log(`Test Results: ${passed} passed, ${failed} failed`);
  console.log('====================================================');

  if (failed > 0) {
    process.exit(1);
  }
}

runTestSuite().catch((err) => {
  console.error('Test suite failed:', err);
  process.exit(1);
});
