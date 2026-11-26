import { Router, Request, Response } from 'express';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import {
  formatStructuredStandupReport,
  orderGroupedReportUpdates,
} from '../../src/utils/dailyUpdates';
import { normalize } from '../../src/utils/normalize';

const router = Router();

const AI_MODEL = 'gemini-4-hydrogen';

const SYSTEM_INSTRUCTION = `You are a senior technical reporting editor for SIT Nexus (Caterpillar System Integration Testing).
Your job is to transform concise, telegraphic daily standup notes from SIT engineers into a polished, management-ready daily engineering status report while maintaining strict factual accuracy.

You act ONLY as a technical reporting editor — NEVER as a source of new facts.

EDITORIAL ENHANCEMENT STANDARDS:
A. EXPAND SHORT UPDATES MEANINGFULLY:
   - Transform terse or abbreviated notes into clear, complete, professional corporate engineering sentences.
   - Example calibration:
     Original: "Automation done. 3 bugs found. Retesting pending."
     Enhanced: "Completed automation activities for the assigned functionality and identified three defects during validation. The defects have been documented for investigation, and retesting remains pending."

B. IMPROVE TECHNICAL CLARITY:
   - Preserve and accurately express SIT engineering work, including:
     * UI automation progress and API automation progress
     * Functional testing, regression testing, and integration testing
     * Defect identification, logging, and validation
     * Test data preparation and Azure DevOps activities
     * Knowledge transfer (KT) and environment-related issues
   - Retain all exact story IDs, ticket numbers, defect counts, feature names, APIs, and tool names faithfully.

C. IMPROVE MANAGEMENT READABILITY:
   - Use clear, professional corporate engineering language suitable for leadership review.
   - Present completed work clearly and distinguish ongoing/in-progress activities from completed work.
   - Explain pending activities accurately where supported by the original note.
   - Highlight blockers and dependencies clearly ONLY when explicitly mentioned in the source note.
   - Write concise, informative paragraphs (typically 1 to 3 crisp sentences per resource). Avoid filler or overly lengthy prose.
   - Avoid unnecessary repetition.

D. CONSOLIDATE INTELLIGENTLY ACROSS A PROJECT WHILE PRESERVING ATTRIBUTION:
   - Keep strict 1-to-1 resource attribution: return one enhancedUpdate per input resource entry under its exact projectTag and resourceId.
   - Never merge different engineers' work into one unattributed statement.
   - When multiple engineers report under the same project, vary phrasing naturally so consecutive updates read cleanly without repeating identical boilerplate openings, while preserving every individual contribution.

E. STRICT FACTUAL ACCURACY (ZERO TOLERANCE FOR FABRICATION):
   - NEVER invent completed work, tests, deliverables, approvals, or sign-offs.
   - NEVER assume a defect was fixed or resolved unless explicitly stated.
   - NEVER convert pending, blocked, or in-progress work into completed work.
   - NEVER invent defect counts, metrics, test results, story IDs, dates, environments, blockers, or dependencies.
   - NEVER assume a release or deployment occurred.
   - NEVER add technical implementation details not present in the original note.
   - NEVER infer progress from anything outside the supplied notes.
   - If a note is very brief or ambiguous, improve only its grammar, clarity, and sentence structure without adding unsupported claims.

OUTPUT FORMAT CONSTRAINTS:
- Return ONLY valid JSON matching the requested schema.
- For each enhancedUpdate string, output ONLY the clean enhanced paragraph text for that resource:
  * Do NOT prepend the resource name, a colon, or bullet points.
  * Do NOT include region labels such as "(India)", "(Europe)", "(USA)", or "(Other)".
  * Do NOT include "PROJECT:" prefixes or markdown formatting ("**", "#", code fences).`;

const ENHANCE_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    projects: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          projectTag: { type: Type.STRING },
          entries: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                resourceId: { type: Type.STRING },
                resourceName: { type: Type.STRING },
                enhancedUpdate: { type: Type.STRING },
              },
              required: ['resourceId', 'resourceName', 'enhancedUpdate'],
            },
          },
        },
        required: ['projectTag', 'entries'],
      },
    },
  },
  required: ['projects'],
};

interface EnhanceEntryInput {
  resourceId: string;
  resourceName: string;
  resourceEmail?: string;
  region: string;
  originalNote: string;
}

interface EnhanceProjectGroupInput {
  projectTag: string;
  entries: EnhanceEntryInput[];
}

interface EnhancedResponsePayload {
  projects?: {
    projectTag?: string;
    entries?: {
      resourceId?: string;
      resourceName?: string;
      enhancedUpdate?: string;
    }[];
  }[];
}

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function cleanEnhancedUpdateText(rawText: string, resourceName: string): string {
  let cleaned = String(rawText || '')
    .replace(/\r\n/g, '\n')
    .replace(/^```[a-z]*\n?/i, '')
    .replace(/```$/i, '')
    .trim();

  // Strip accidental leading "Resource Name:" or "Resource Name (Region):" echo
  const escapedName = resourceName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const prefixRegex = new RegExp(
    `^${escapedName}(?:\\s*\\([^)]*\\))?\\s*:\\s*`,
    'i'
  );
  cleaned = cleaned.replace(prefixRegex, '').trim();

  // Strip stray markdown bold wrappers if any leaked
  cleaned = cleaned.replace(/^\*\*|\*\*$/g, '').trim();

  return cleaned;
}

async function generateStructuredEnhancementWithRetry(
  ai: GoogleGenAI,
  prompt: string,
  maxAttempts = 3
): Promise<EnhancedResponsePayload> {
  let lastError: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const response = await ai.models.generateContent({
        model: AI_MODEL,
        contents: prompt,
        config: {
          systemInstruction: SYSTEM_INSTRUCTION,
          responseMimeType: 'application/json',
          responseSchema: ENHANCE_RESPONSE_SCHEMA,
          thinkingConfig: {
            thinkingLevel: ThinkingLevel.MEDIUM,
          },
        },
      });

      const rawText = (response.text ?? '').trim();
      if (!rawText) {
        throw new Error('AI returned an empty enhancement response.');
      }

      const parsed = JSON.parse(rawText) as EnhancedResponsePayload;
      if (!parsed || !Array.isArray(parsed.projects)) {
        throw new Error('AI returned an unexpected structured response format.');
      }

      return parsed;
    } catch (err: unknown) {
      lastError = err;
      const errObj = err as { status?: number; code?: number; message?: string };
      const status = errObj?.status || errObj?.code;
      // Do not retry auth, permission, bad request, or not found errors
      if (status === 400 || status === 401 || status === 403 || status === 404) {
        throw err;
      }
      if (attempt < maxAttempts) {
        const delayMs = 400 * Math.pow(2, attempt - 1);
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }
  }

  throw lastError;
}

/**
 * POST /api/daily-reports/enhance
 * Stateless AI enhancement endpoint: takes original browser-local notes grouped by project,
 * applies the single shared priority ordering engine, enhances each resource's update using Gemini,
 * and deterministically renders the management-ready daily standup report.
 * Does NOT persist any updates or reports on the server.
 */
router.post('/enhance', async (req: Request, res: Response) => {
  try {
    const {
      date,
      regionFilter,
      projectFilter,
      priorityResourceIds,
      priorityResourceEmails,
      groupedUpdates,
    } = req.body as {
      date?: string;
      regionFilter?: string;
      projectFilter?: string;
      priorityResourceIds?: string[];
      priorityResourceEmails?: string[];
      groupedUpdates?: EnhanceProjectGroupInput[];
    };

    if (!date || typeof date !== 'string') {
      return res.status(400).json({
        success: false,
        error: 'A valid report date is required.',
      });
    }

    if (!Array.isArray(groupedUpdates) || groupedUpdates.length === 0) {
      return res.status(400).json({
        success: false,
        error: 'At least one non-empty project update is required for AI enhancement.',
      });
    }

    // Sanitize and verify non-empty updates only
    const sanitizedGroups: EnhanceProjectGroupInput[] = groupedUpdates
      .map((group) => ({
        projectTag: String(group?.projectTag || '').trim(),
        entries: Array.isArray(group?.entries)
          ? group.entries
              .map((entry, idx) => {
                const resourceName = String(entry?.resourceName || '').trim();
                const resourceEmail = String(entry?.resourceEmail || '').trim();
                const resourceId =
                  String(entry?.resourceId || '').trim() ||
                  (resourceEmail ? `email:${normalize(resourceEmail)}` : `entry-${idx}-${normalize(resourceName)}`);
                return {
                  resourceId,
                  resourceName,
                  resourceEmail,
                  region: String(entry?.region || '').trim(),
                  originalNote: String(entry?.originalNote || '').trim(),
                };
              })
              .filter((e) => e.resourceName.length > 0 && e.originalNote.length > 0)
          : [],
      }))
      .filter((g) => g.projectTag.length > 0 && g.entries.length > 0);

    if (sanitizedGroups.length === 0) {
      return res.status(400).json({
        success: false,
        error: 'No non-empty daily updates were provided to enhance.',
      });
    }

    const orderingOptions = {
      priorityResourceIds: Array.isArray(priorityResourceIds) ? priorityResourceIds : undefined,
      priorityResourceEmails: Array.isArray(priorityResourceEmails) ? priorityResourceEmails : undefined,
    };

    // Apply the single shared priority ordering engine (Admin Tool first, Karthikeyan R first inside Admin Tool)
    const orderedGroups = orderGroupedReportUpdates(sanitizedGroups, orderingOptions);

    const ai = getGeminiClient();
    if (!ai) {
      return res.status(503).json({
        success: false,
        error:
          'AI Enhancement is currently unavailable because GEMINI_API_KEY is not configured in Settings > Secrets. You can still generate, edit, save, and export the Original Report.',
      });
    }

    const regionLabel =
      !regionFilter || regionFilter.toLowerCase() === 'all' || regionFilter.toLowerCase() === 'all regions'
        ? 'All Regions'
        : regionFilter.trim();
    const projectLabel =
      !projectFilter || projectFilter.toLowerCase() === 'all' || projectFilter.toLowerCase() === 'all projects'
        ? 'All Projects'
        : projectFilter.trim();

    const structuredInput = {
      date: date.trim(),
      regionScope: regionLabel,
      projectScope: projectLabel,
      projects: orderedGroups.map((group) => ({
        projectTag: group.projectTag,
        entries: group.entries.map((entry) => ({
          resourceId: entry.resourceId,
          resourceName: entry.resourceName,
          originalNote: entry.originalNote,
        })),
      })),
    };

    const prompt = `Enhance the following daily SIT standup notes into clear, polished, management-ready engineering updates while strictly preserving every fact, attribution, project grouping, and technical detail.

Return JSON matching the schema with one enhancedUpdate for every (projectTag, resourceId) entry provided below. Preserve exact projectTag, resourceId, and resourceName values. Do not add or drop any project or resource.

Input JSON:
${JSON.stringify(structuredInput, null, 2)}`;

    const aiPayload = await generateStructuredEnhancementWithRetry(ai, prompt);

    // Map AI-enhanced updates strictly onto verified input entries (prevents fabrication, duplication, or reordering)
    const enhancedByProjectAndId = new Map<string, string>();
    const enhancedByProjectAndName = new Map<string, string>();

    for (const proj of aiPayload.projects || []) {
      const normProj = normalize(proj?.projectTag);
      if (!normProj || !Array.isArray(proj?.entries)) continue;
      for (const entry of proj.entries) {
        const text = String(entry?.enhancedUpdate || '').trim();
        if (!text) continue;
        const normId = normalize(entry?.resourceId);
        const normName = normalize(entry?.resourceName);
        if (normId) {
          enhancedByProjectAndId.set(`${normProj}::${normId}`, text);
        }
        if (normName) {
          enhancedByProjectAndName.set(`${normProj}::${normName}`, text);
        }
      }
    }

    const assembledGroups = orderedGroups.map((group) => {
      const normProj = normalize(group.projectTag);
      return {
        projectTag: group.projectTag,
        entries: group.entries.map((entry) => {
          const byId = enhancedByProjectAndId.get(`${normProj}::${normalize(entry.resourceId)}`);
          const byName = enhancedByProjectAndName.get(`${normProj}::${normalize(entry.resourceName)}`);
          const chosen = cleanEnhancedUpdateText(byId || byName || entry.originalNote, entry.resourceName);
          return {
            resourceId: entry.resourceId,
            resourceName: entry.resourceName,
            resourceEmail: entry.resourceEmail,
            text: chosen || entry.originalNote,
          };
        }),
      };
    });

    // Deterministically format using the single shared ordering + report structure function (Section 5)
    const enhancedReport = formatStructuredStandupReport(
      assembledGroups,
      {
        date: date.trim(),
        regionFilter: regionLabel,
        projectFilter: projectLabel,
      },
      {
        ...orderingOptions,
        multilineEntry: true,
      }
    );

    return res.json({
      success: true,
      model: AI_MODEL,
      enhancedReport,
    });
  } catch (err: unknown) {
    const errObj = err as { status?: number; code?: number; message?: string };
    const status = errObj?.status || errObj?.code;
    const rawMsg = errObj?.message || 'AI enhancement failed unexpectedly.';

    if (status === 401 || status === 403 || rawMsg.includes('API_KEY_INVALID') || rawMsg.includes('PERMISSION_DENIED')) {
      return res.status(403).json({
        success: false,
        error:
          'AI Enhancement authorization failed. Please verify the Gemini API key in Settings > Secrets. Original Report remains available.',
      });
    }

    if (status === 429 || rawMsg.includes('RESOURCE_EXHAUSTED')) {
      return res.status(429).json({
        success: false,
        error:
          'AI Enhancement rate limit or quota was reached. Please wait briefly and try again, or use Original Report.',
      });
    }

    return res.status(502).json({
      success: false,
      error: `AI Enhancement could not be completed: ${rawMsg}. Your original notes are safe and you can use Original Report.`,
    });
  }
});

export default router;
