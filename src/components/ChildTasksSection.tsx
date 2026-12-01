import React from 'react';
import {
  CheckSquare,
  ChevronDown,
  ChevronUp,
  AlertTriangle,
  RefreshCw,
  ListChecks,
} from 'lucide-react';
import { ChildTask, ChildTasksLoadState } from '../types';
import { getChildTaskStateBadgeClasses } from '../utils/childTasks';

export const CHILD_TASKS_EMPTY_MESSAGE = 'No child Tasks linked to this User Story.';
export const CHILD_TASKS_LOADING_MESSAGE = 'Loading child Tasks...';
export const CHILD_TASKS_ERROR_MESSAGE =
  'Unable to retrieve child Tasks from Azure DevOps. Please refresh the query.';

interface ChildTasksToggleButtonProps {
  storyId: number;
  childTasks?: ChildTask[];
  status?: ChildTasksLoadState;
  isExpanded: boolean;
  onToggle: () => void;
  variant?: 'light' | 'dark';
  compact?: boolean;
}

/**
 * Compact Caterpillar-styled expand/collapse control attached to a parent User Story.
 * Hidden automatically when there are 0 child Tasks and no loading/error state so
 * stories without child Tasks stay clean without an unnecessary empty section.
 */
export const ChildTasksToggleButton: React.FC<ChildTasksToggleButtonProps> = ({
  storyId,
  childTasks = [],
  status,
  isExpanded,
  onToggle,
  variant = 'light',
  compact = false,
}) => {
  const count = childTasks.length;
  const isLoading = status === 'loading';
  const isError = status === 'error';

  // Do not show an unnecessary control when no child Tasks exist and retrieval succeeded (or wasn't needed)
  if (!isLoading && !isError && count === 0) {
    return null;
  }

  const label = isLoading
    ? 'Loading Tasks...'
    : isError && count === 0
    ? 'Child Tasks Error'
    : `${count} Child ${count === 1 ? 'Task' : 'Tasks'}`;

  const baseClasses =
    variant === 'dark'
      ? isError
        ? 'bg-red-950/50 text-red-300 border-red-800 hover:bg-red-950/80'
        : isExpanded
        ? 'bg-[#FFCD11]/15 text-[#FFCD11] border-[#FFCD11]/60'
        : 'bg-neutral-950 text-neutral-300 border-neutral-700 hover:border-[#FFCD11]/60 hover:text-[#FFCD11]'
      : isError
      ? 'bg-red-50 text-red-700 border-red-200 hover:bg-red-100/80'
      : isExpanded
      ? 'bg-[#FEF9C3] text-[#1C1C1C] border-[#FFCD11] font-bold'
      : 'bg-[#F9FAFB] text-[#374151] border-[#D1D5DB] hover:bg-[#FEF9C3]/60 hover:border-[#FFCD11] hover:text-[#1C1C1C]';

  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onToggle();
      }}
      aria-expanded={isExpanded}
      aria-controls={`child-tasks-story-${storyId}`}
      className={`inline-flex items-center gap-1.5 font-mono font-semibold rounded-md border transition-colors cursor-pointer shrink-0 ${
        compact ? 'text-[10px] px-2 py-0.5' : 'text-[11px] px-2.5 py-1'
      } ${baseClasses}`}
      title={
        isExpanded
          ? `Collapse child Tasks for User Story #${storyId}`
          : `Expand child Tasks for User Story #${storyId}`
      }
    >
      {isLoading ? (
        <RefreshCw className="w-3 h-3 animate-spin shrink-0" />
      ) : isError ? (
        <AlertTriangle className="w-3 h-3 shrink-0" />
      ) : (
        <ListChecks className="w-3 h-3 shrink-0" />
      )}
      <span>{label}</span>
      {isExpanded ? (
        <ChevronUp className="w-3 h-3 shrink-0" />
      ) : (
        <ChevronDown className="w-3 h-3 shrink-0" />
      )}
    </button>
  );
};

interface ChildTasksPanelProps {
  storyId: number;
  childTasks?: ChildTask[];
  status?: ChildTasksLoadState;
  errorMessage?: string;
  matchingTaskIds?: Set<number>;
  onRetry?: (storyId: number) => void;
  variant?: 'light' | 'dark';
}

/**
 * Visually distinct nested panel displaying actual Azure DevOps child Tasks
 * directly underneath their parent User Story. Read-only visibility only —
 * never mutates parent or child states or alters parent story points.
 */
export const ChildTasksPanel: React.FC<ChildTasksPanelProps> = ({
  storyId,
  childTasks = [],
  status,
  errorMessage,
  matchingTaskIds,
  onRetry,
  variant = 'light',
}) => {
  const isDark = variant === 'dark';
  const isLoading = status === 'loading';
  const isError = status === 'error';

  const containerClasses = isDark
    ? 'mt-2.5 ml-2 pl-3 pr-2.5 py-2.5 rounded-lg bg-neutral-950/80 border border-neutral-800 border-l-3 border-l-[#FFCD11]'
    : 'mt-2.5 ml-1 sm:ml-4 pl-3 pr-3 py-2.5 rounded-lg bg-[#F8FAFC] border border-[#E5E7EB] border-l-3 border-l-[#FFCD11]';

  return (
    <div
      id={`child-tasks-story-${storyId}`}
      className={containerClasses}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="flex items-center justify-between gap-2 mb-2">
        <span
          className={`text-[10px] font-mono uppercase tracking-wider font-bold flex items-center gap-1.5 ${
            isDark ? 'text-neutral-400' : 'text-[#4B5563]'
          }`}
        >
          <ListChecks className={`w-3 h-3 ${isDark ? 'text-[#FFCD11]' : 'text-[#1C1C1C]'}`} />
          <span>
            Linked Child Tasks ({childTasks.length})
          </span>
        </span>

        {isError && onRetry && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onRetry(storyId);
            }}
            className={`text-[10px] font-mono font-bold px-2 py-0.5 rounded border flex items-center gap-1 cursor-pointer transition-colors ${
              isDark
                ? 'bg-neutral-900 border-neutral-700 text-[#FFCD11] hover:bg-neutral-800'
                : 'bg-white border-[#D1D5DB] text-[#1C1C1C] hover:bg-[#FEF9C3]'
            }`}
          >
            <RefreshCw className="w-2.5 h-2.5" />
            <span>Retry</span>
          </button>
        )}
      </div>

      {isLoading ? (
        <div
          className={`flex items-center gap-2 py-1.5 text-xs font-mono ${
            isDark ? 'text-neutral-400' : 'text-[#6B7280]'
          }`}
        >
          <RefreshCw className="w-3.5 h-3.5 animate-spin text-[#CA8A04]" />
          <span>{CHILD_TASKS_LOADING_MESSAGE}</span>
        </div>
      ) : isError && childTasks.length === 0 ? (
        <div
          role="alert"
          className={`flex items-start gap-2 py-1.5 px-2.5 rounded-md border text-xs ${
            isDark
              ? 'bg-red-950/30 border-red-900/60 text-red-300'
              : 'bg-red-50 border-red-200 text-red-700'
          }`}
        >
          <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
          <span>{errorMessage || CHILD_TASKS_ERROR_MESSAGE}</span>
        </div>
      ) : childTasks.length === 0 ? (
        <p
          className={`text-xs font-mono py-1 ${
            isDark ? 'text-neutral-500' : 'text-[#6B7280]'
          }`}
        >
          {CHILD_TASKS_EMPTY_MESSAGE}
        </p>
      ) : (
        <div className="flex flex-col gap-1.5">
          {isError && (
            <div
              role="alert"
              className={`flex items-start gap-2 py-1.5 px-2.5 rounded-md border text-[11px] mb-1 ${
                isDark
                  ? 'bg-amber-950/30 border-amber-800/60 text-amber-300'
                  : 'bg-amber-50 border-amber-200 text-amber-800'
              }`}
            >
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <span>{errorMessage || CHILD_TASKS_ERROR_MESSAGE}</span>
            </div>
          )}

          <ul className="flex flex-col gap-1.5">
            {childTasks.map((task) => {
              const isHighlighted = Boolean(matchingTaskIds && matchingTaskIds.has(task.id));
              return (
                <li
                  key={task.id}
                  className={`flex flex-col sm:flex-row sm:items-center justify-between gap-2 px-2.5 py-2 rounded-lg border transition-colors ${
                    isDark
                      ? isHighlighted
                        ? 'bg-[#FFCD11]/10 border-[#FFCD11]/60'
                        : 'bg-neutral-900/90 border-neutral-800'
                      : isHighlighted
                      ? 'bg-[#FEF9C3]/70 border-[#FFCD11]'
                      : 'bg-white border-[#E5E7EB]'
                  }`}
                >
                  <div className="flex items-start sm:items-center gap-2 min-w-0 flex-1">
                    <CheckSquare
                      className={`w-3.5 h-3.5 shrink-0 mt-0.5 sm:mt-0 ${
                        isDark ? 'text-[#FFCD11]' : 'text-[#B45309]'
                      }`}
                      aria-hidden="true"
                    />
                    <span
                      className={`font-mono text-[11px] font-bold shrink-0 ${
                        isDark ? 'text-[#FFCD11]' : 'text-[#1C1C1C]'
                      }`}
                    >
                      Task #{task.id}
                    </span>
                    <span className={isDark ? 'text-neutral-600' : 'text-[#D1D5DB]'}>—</span>
                    <span
                      className={`text-xs font-medium break-words ${
                        isDark ? 'text-neutral-200' : 'text-[#1F2937]'
                      }`}
                      title={task.title}
                    >
                      {task.title}
                    </span>
                  </div>

                  {/* Actual Azure DevOps Task State verbatim */}
                  <span
                    className={`inline-flex items-center self-start sm:self-center text-[10px] font-mono font-semibold px-2 py-0.5 rounded-full border shrink-0 ${getChildTaskStateBadgeClasses(
                      task.state,
                      variant
                    )}`}
                  >
                    {task.state}
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
};
