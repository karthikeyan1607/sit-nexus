import { Router, Request, Response } from 'express';
import { db, StoredStory, StoredClosureAudit, StoredClosureAuditDetail } from '../db';
import { adoService, QueryExecutionInput } from '../adoService';
import { StateTransitionService } from '../services/stateTransition';
import { IdentityMatcher, NormalizedResourceIdentity } from '../services/identityMatcher';
import { normalize, parseTags, matchesProjectTag } from '../services/normalize';
import { childTaskService } from '../services/childTaskService';

import { AzureClient, IterationService } from '../../backend/src/integrations/azureDevOps';

const router = Router();

// GET /api/query/sprints (or /api/sprints) - Retrieve available iteration paths (live ADO or verified standardized)
export async function handleGetSprints(req: Request, res: Response) {
  const pat = (req.headers['x-ado-pat'] as string) || (req.headers['authorization'] ? req.headers['authorization'].replace(/^Bearer\s+/i, '') : '');
  const activeManager = db.getActiveManager();
  const org = String(activeManager.organization || 'cat-digital').trim();
  const proj = String(activeManager.project || 'Cat Digital').trim();

  if (pat && pat.trim().length > 0 && org && proj) {
    try {
      const client = new AzureClient(org, proj);
      const iterationService = new IterationService(client);
      const liveIterations = await iterationService.getIterations(pat.trim());
      const filteredIterations = (liveIterations || []).filter((it) => {
        const p = `${it.path || ''} ${it.name || ''}`.toLowerCase();
        return !p.includes('sprint 19') && !p.includes('sprint 18') && !p.includes('2024');
      });
      if (filteredIterations && filteredIterations.length > 0) {
        return res.json({
          success: true,
          source: 'ado-live',
          sprints: filteredIterations.map((it) => ({
            id: it.id,
            name: it.name,
            path: it.path,
            startDate: it.startDate,
            endDate: it.endDate,
            isCurrent: it.isCurrent,
          })),
        });
      }

    } catch {
      // Fall through to database standardized sprints
    }
  }

  const sprints = db.getAvailableSprints();
  res.json({ success: true, source: 'standardized', sprints });
}

router.get('/sprints', handleGetSprints);


// GET /api/query/area-paths (or /api/area-paths) - Retrieve configurable Area Paths
router.get('/area-paths', (req: Request, res: Response) => {
  const areaPaths = db.getAvailableAreaPaths();
  res.json({ success: true, areaPaths });
});

// POST /api/query - Execute Azure DevOps sprint query
router.post('/', async (req: Request, res: Response) => {
  const { region, project, projectTag, sprint, iterationPath, areaPath, forceRefresh } = req.body;

  const targetProjectTag = String(projectTag || project || 'All Projects').trim();
  const targetRegion = String(region || 'All').trim();
  const targetSprint = String(sprint || 'Sprint 20 (Sep 30 - Oct 13)').trim();

  const activeManager = db.getActiveManager();
  const resourceMaster = db.getResources() || [];

  const queryInput: QueryExecutionInput = {
    region: targetRegion,
    projectTag: targetProjectTag,
    sprint: targetSprint,
    iterationPath: iterationPath || undefined,
    areaPath: areaPath || activeManager.areaPath || 'Cat Digital\\Platform\\System-Integration Testing\\P - SIT Energizers',
    forceRefresh: Boolean(forceRefresh),
  };

  const org = String(activeManager.organization || 'cat-digital').trim();
  const proj = String(activeManager.project || 'Cat Digital').trim();

  // Extract PAT from header (localStorage passed via x-ado-pat)
  const pat = (req.headers['x-ado-pat'] as string) || (req.headers['authorization'] ? req.headers['authorization'].replace(/^Bearer\s+/i, '') : '');
  const hasLivePat = Boolean(pat && pat.trim().length > 0);
  const dataSourceEnv = (process.env.DATA_SOURCE || 'azure').toLowerCase();
  const isRealAzureMode = dataSourceEnv === 'azure' || hasLivePat;

  try {
    let result;
    if (isRealAzureMode) {
      if (!hasLivePat) {
        return res.status(401).json({
          success: false,
          error: {
            code: 'AZURE_DEVOPS_NOT_CONNECTED',
            message: 'Azure DevOps Personal Access Token (PAT) is required. Please connect your Azure DevOps account.',
            statusCode: 401,
          },
          stories: [],
          resources: [],
          summary: {
            totalResources: resourceMaster.length,
            totalStories: 0,
            totalStoryPoints: 0,
            activePoints: 0,
            completedPoints: 0,
            blockedCount: 0,
          },
          durationMs: 0,
          manager: {
            name: activeManager.name,
            organization: org,
            project: proj,
            isConnected: false,
          },
          diagnostics: {
            organization: org,
            project: proj,
            workItemType: 'User Story',
            areaPath: queryInput.areaPath || '',
            iterationPath: queryInput.iterationPath || '',
            region: targetRegion,
            projectTag: targetProjectTag,
            resourceMasterCount: resourceMaster.length,
            regionResourceCount: 0,
            generatedWiql: '',
            returnedWorkItemIdsCount: 0,
            workItemIds: [],
            retrievedWorkItemsCount: 0,
            matchedResourceCount: 0,
            finalStoryCount: 0,
            notes: 'Azure DevOps connection required. Enter PAT to query live work items.'
          }
        });
      }

      result = await adoService.executeLiveAzureQuery(
        queryInput,
        resourceMaster,
        org,
        proj,
        pat.trim()
      );
    } else {
      const stories = db.getStories();
      result = adoService.executeQuery(
        queryInput,
        stories,
        resourceMaster,
        org,
        proj
      );
    }

    // Convert resource master to normalized identities for identity matching warnings
    const normalizedMaster: NormalizedResourceIdentity[] = resourceMaster
      .filter((r) => r && (r.name || r.email))
      .map((r) => ({
        id: String(r.id || ''),
        name: String(r.name || ''),
        normalizedName: normalize(r.normalized_name || r.name),
        email: String(r.email || ''),
        normalizedEmail: normalize(r.normalized_email || r.email),
        region: String(r.region || 'Other'),
      }));

    // Check for unmatched identities across queried stories
    const unmatchedWarnings: string[] = [];
    const checkedAssignees = new Set<string>();

    for (const story of result.stories) {
      const assigneeKey = normalize(story.assignedTo);
      if (assigneeKey && !checkedAssignees.has(assigneeKey)) {
        checkedAssignees.add(assigneeKey);
        const match = IdentityMatcher.matchAssignee(
          story.resourceEmail ? `${story.assignedTo} <${story.resourceEmail}>` : story.assignedTo,
          normalizedMaster
        );
        if (!match.isMatched && match.warning) {
          unmatchedWarnings.push(match.warning);
        }
      }
    }

    return res.json({
      success: true,
      dataSource: isRealAzureMode ? 'azure' : 'mock',
      manager: {
        name: activeManager.name,
        organization: org,
        project: proj,
        isConnected: Boolean(activeManager.isConnected || pat),
      },
      ...result,
      warnings: unmatchedWarnings,
    });
  } catch (err: any) {
    const statusCode = err?.statusCode || 500;
    const errorCode = err?.code || 'AZURE_QUERY_ERROR';
    const message = err?.message || 'Failed to execute query against Azure DevOps.';
    return res.status(statusCode).json({
      success: false,
      error: {
        code: errorCode,
        message,
        statusCode,
      },
      diagnostics: {
        organization: org,
        project: proj,
        workItemType: 'User Story',
        areaPath: queryInput.areaPath || '',
        iterationPath: queryInput.iterationPath || '',
        region: targetRegion,
        projectTag: targetProjectTag,
        resourceMasterCount: resourceMaster.length,
        regionResourceCount: 0,
        generatedWiql: '',
        returnedWorkItemIdsCount: 0,
        workItemIds: [],
        retrievedWorkItemsCount: 0,
        matchedResourceCount: 0,
        finalStoryCount: 0,
        notes: `Query failed: ${message}`
      }
    });
  }
});

// GET /api/query/stories - Retrieve all stories with optional filtering (Section 15)
router.get('/stories', (req: Request, res: Response) => {
  const { region, sprint, project, resource, state, search } = req.query;
  let filtered = db.getStories() || [];

  if (region && normalize(region) !== 'all') {
    filtered = filtered.filter((s) => normalize(s?.region) === normalize(region));
  }
  if (sprint && normalize(sprint) !== 'all') {
    filtered = filtered.filter((s) => normalize(s?.sprint) === normalize(sprint));
  }
  if (project && normalize(project) !== 'all' && normalize(project) !== 'all projects') {
    filtered = filtered.filter((s) => matchesProjectTag(s?.tags || s?.tag, s?.project, project));
  }
  if (resource) {
    const rQuery = normalize(resource);
    filtered = filtered.filter((s) => normalize(s?.assignedTo).includes(rQuery));
  }
  if (state && normalize(state) !== 'all') {
    filtered = filtered.filter((s) => normalize(s?.status) === normalize(state));
  }
  if (search) {
    const q = normalize(search);
    filtered = filtered.filter((s) => 
      normalize(s?.id).includes(q) ||
      normalize(s?.title).includes(q) ||
      normalize(s?.assignedTo).includes(q) ||
      normalize(s?.tag).includes(q) ||
      normalize(s?.project).includes(q)
    );
  }

  res.json({
    success: true,
    totalCount: filtered.length,
    stories: filtered,
  });
});

// PATCH /api/query/stories/:id - Update story status, points, notes
router.patch('/stories/:id', (req: Request, res: Response) => {
  const id = Number(req.params.id);
  const { status, storyPoints, standupNotes, blockedReason, isReviewedToday } = req.body;

  const updated = db.updateStory(id, {
    ...(status ? { status } : {}),
    ...(storyPoints !== undefined ? { storyPoints: Number(storyPoints) } : {}),
    ...(standupNotes !== undefined ? { standupNotes } : {}),
    ...(blockedReason !== undefined ? { blockedReason } : {}),
    ...(isReviewedToday !== undefined ? { isReviewedToday } : {}),
  });

  if (!updated) {
    return res.status(404).json({ error: `Story #${id} not found.` });
  }

  res.json({
    success: true,
    message: `Story #${id} updated in Azure DevOps backlog.`,
    story: updated,
  });
});

// POST /api/query/stories/child-tasks - Batch retrieve/refresh child Tasks for specific User Story IDs
router.post('/stories/child-tasks', async (req: Request, res: Response) => {
  const { storyIds, forceRefresh = true } = req.body || {};
  const normalizedIds = Array.isArray(storyIds)
    ? Array.from(
        new Set(
          storyIds
            .map((id: unknown) => Number(id))
            .filter((id: number) => Number.isInteger(id) && id > 0)
        )
      ).slice(0, 500)
    : [];

  if (normalizedIds.length === 0) {
    return res.json({
      success: true,
      childTasksByStoryId: {},
      statusByStoryId: {},
      errorByStoryId: {},
    });
  }

  const pat =
    (req.headers['x-ado-pat'] as string) ||
    (req.headers['authorization']
      ? req.headers['authorization'].replace(/^Bearer\s+/i, '')
      : '');

  if (!pat || !pat.trim()) {
    return res.status(401).json({
      success: false,
      error: {
        code: 'AZURE_DEVOPS_NOT_CONNECTED',
        message: 'Azure DevOps Personal Access Token (PAT) is required to retrieve child Tasks.',
        statusCode: 401,
      },
    });
  }

  const activeManager = db.getActiveManager();
  const org = String(activeManager.organization || 'cat-digital').trim();
  const proj = String(activeManager.project || 'Cat Digital').trim();

  const result = await childTaskService.fetchChildTasksForStoryIds(normalizedIds, {
    organization: org,
    project: proj,
    pat: pat.trim(),
    forceRefresh: Boolean(forceRefresh),
  });

  const childTasksByStoryId: Record<string, unknown[]> = {};
  const statusByStoryId: Record<string, string> = {};
  const errorByStoryId: Record<string, string> = {};

  for (const id of normalizedIds) {
    const key = String(id);
    childTasksByStoryId[key] = result.tasksByStoryId.get(id) ?? [];
    statusByStoryId[key] = result.statusByStoryId.get(id) ?? 'loaded';
    const err = result.errorByStoryId.get(id);
    if (err) {
      errorByStoryId[key] = err;
    }
  }

  return res.json({
    success: true,
    childTasksByStoryId,
    statusByStoryId,
    errorByStoryId,
    metrics: result.metrics,
  });
});

// -------------------------------------------------------------
// SPRINT CLOSURE MODULE ENDPOINTS (Sections 21 - 26)
// -------------------------------------------------------------

// POST /api/query/sprint-close/preview or /api/sprint-close/preview - Generate Preview Before Closure (Sections 1 - 14)
router.post(['/sprint-close/preview', '/preview'], async (req: Request, res: Response) => {
  const { sprint, iterationPath, areaPath, region, actionType = 'close_internal_review' } = req.body;
  const activeManager = db.getActiveManager();
  const resourceMaster = db.getResources() || [];

  const org = String(activeManager.organization || 'cat-digital').trim();
  const proj = String(activeManager.project || 'Cat Digital').trim();
  const targetArea = String(areaPath || activeManager.areaPath || 'Cat Digital\\Platform\\System-Integration Testing\\P - SIT Energizers').trim();
  const targetIteration = String(iterationPath || sprint || 'Cat Digital\\2026\\Sprint 20 (Sep 30 - Oct 13)').trim();
  const targetRegion = String(region || 'All').trim();

  // Extract live PAT from header
  const pat = (req.headers['x-ado-pat'] as string) || (req.headers['authorization'] ? req.headers['authorization'].replace(/^Bearer\s+/i, '') : '');

  try {
    const previewResult = await adoService.executeSprintClosurePreview(
      {
        organization: org,
        project: proj,
        areaPath: targetArea,
        iterationPath: targetIteration,
        region: targetRegion,
      },
      resourceMaster,
      pat ? pat.trim() : undefined
    );

    return res.json({
      success: true,
      sprint: targetIteration,
      iterationPath: targetIteration,
      areaPath: targetArea,
      region: targetRegion,
      actionType,
      targetNewState: 'Closed',
      affectedResourcesCount: previewResult.affectedResourcesCount,
      affectedStoriesCount: previewResult.affectedStoriesCount,
      totalStoryPoints: previewResult.totalStoryPoints,
      stories: previewResult.eligibleStories,
      allRetrievedStories: previewResult.stories,
      ineligibleStories: previewResult.ineligibleStories,
      diagnostics: previewResult.diagnostics,
      wiql: previewResult.wiql,
      managerCanUpdate: Boolean(activeManager.permissions?.workItemUpdate ?? true),
      dataSource: previewResult.dataSource,
    });
  } catch (err: unknown) {
    const errorObj = err as any;
    const statusCode = errorObj?.statusCode || 500;
    const errorCode = errorObj?.code || 'AZURE_CLOSURE_ERROR';
    const message = errorObj?.message || 'Failed to generate sprint closure preview from Azure DevOps.';
    return res.status(statusCode).json({
      success: false,
      error: {
        code: errorCode,
        message,
        statusCode,
      },
    });
  }
});

// POST /api/query/sprint-close/execute or /api/sprint-close/execute - Bulk Update Azure DevOps Stories (Sections 15 - 19)
router.post(['/sprint-close/execute', '/execute'], async (req: Request, res: Response) => {
  const { sprint, iterationPath, areaPath, region, storyIds = [] } = req.body;
  const activeManager = db.getActiveManager();
  const resourceMaster = db.getResources() || [];

  // Permission Check
  if (activeManager.permissions && !activeManager.permissions.workItemUpdate) {
    return res.status(403).json({
      success: false,
      error: {
        code: 'AZURE_PERMISSION_DENIED',
        message: 'Permission Denied: You do not have permission to close or update sprint stories in Azure DevOps.'
      }
    });
  }

  const org = String(activeManager.organization || 'cat-digital').trim();
  const proj = String(activeManager.project || 'Cat Digital').trim();
  const targetArea = String(areaPath || activeManager.areaPath || 'Cat Digital\\Platform\\System-Integration Testing\\P - SIT Energizers').trim();
  const targetIteration = String(iterationPath || sprint || 'Cat Digital\\2026\\Sprint 20 (Sep 30 - Oct 13)').trim();
  const targetRegion = String(region || 'All').trim();

  const pat = (req.headers['x-ado-pat'] as string) || (req.headers['authorization'] ? req.headers['authorization'].replace(/^Bearer\s+/i, '') : '');

  try {
    const result = await adoService.executeSprintClosureUpdate(
      {
        organization: org,
        project: proj,
        areaPath: targetArea,
        iterationPath: targetIteration,
        region: targetRegion,
        storyIds: Array.isArray(storyIds) ? storyIds.map(Number) : [],
        managerName: activeManager.name,
        managerId: activeManager.id,
      },
      resourceMaster,
      pat ? pat.trim() : undefined
    );

    return res.json(result);
  } catch (err: unknown) {
    const errorObj = err as any;
    const statusCode = errorObj?.statusCode || 500;
    const message = errorObj?.message || 'Failed to execute closure against Azure DevOps.';
    return res.status(statusCode).json({
      success: false,
      error: {
        code: 'CLOSURE_EXECUTION_FAILED',
        message,
        statusCode,
      },
    });
  }
});

// GET /api/query/sprint-close/history or /api/sprint-close/history - Retrieve closure history & audit logs
router.get(['/sprint-close/history', '/history'], (req: Request, res: Response) => {
  const history = db.getClosureAuditLog();
  res.json({
    success: true,
    history,
    totalCount: history.length,
  });
});

export default router;
