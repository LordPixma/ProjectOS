import { lazy } from "react";
import type { ComponentType } from "react";
import type { ViewType } from "../../shared/types";
import type { ViewProps } from "./types";

export const VIEW_TYPES: { type: ViewType; label: string; icon: string; description: string }[] = [
  { type: "table", label: "Table", icon: "Table2", description: "Spreadsheet-style grid with groups" },
  { type: "kanban", label: "Kanban", icon: "Columns3", description: "Cards in columns by status" },
  { type: "calendar", label: "Calendar", icon: "CalendarDays", description: "Items on a monthly calendar" },
  { type: "timeline", label: "Timeline", icon: "GanttChart", description: "Gantt chart of timelines & dates" },
  { type: "chart", label: "Chart", icon: "BarChart3", description: "Visualise board data" },
  { type: "workload", label: "Workload", icon: "Users", description: "Who's working on what" },
  { type: "files", label: "Files", icon: "Paperclip", description: "All files on this board" },
  { type: "form", label: "Form", icon: "ClipboardList", description: "Collect submissions as items" },
];

export const VIEW_COMPONENTS: Record<ViewType, ComponentType<ViewProps>> = {
  table: lazy(() => import("./TableView")),
  kanban: lazy(() => import("./KanbanView")),
  calendar: lazy(() => import("./CalendarView")),
  timeline: lazy(() => import("./TimelineView")),
  chart: lazy(() => import("./ChartView")),
  workload: lazy(() => import("./WorkloadView")),
  files: lazy(() => import("./FilesView")),
  form: lazy(() => import("./FormView")),
};
