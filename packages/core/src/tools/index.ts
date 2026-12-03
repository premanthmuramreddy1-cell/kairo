import { askUserTool } from './ask.js';
import { editCodeTool, exportFileTool, readCodeTool, runCodeTool, writeProjectTool } from './code.js';
import { documentTool } from './document.js';
import { FORM_TOOLS } from './forms.js';
import { pdfTool } from './pdf.js';
import { planTool, planUpdateTool } from './plan.js';
import { presentationTool } from './presentation.js';
import { setReminderTool, watchSiteTool } from './radar.js';
import { saveSkillTool, useSkillTool } from './skills.js';
import { spreadsheetTool } from './spreadsheet.js';
import type { Tool } from './types.js';
import { fetchPageTool, webSearchTool } from './web.js';

// Deliberately missing: deleting files, sending email/messages, payments. Those tools must not exist.
export const TOOLS: Tool[] = [
  planTool,
  planUpdateTool,
  askUserTool,
  webSearchTool,
  fetchPageTool,
  presentationTool,
  documentTool,
  pdfTool,
  spreadsheetTool,
  writeProjectTool,
  runCodeTool,
  readCodeTool,
  editCodeTool,
  exportFileTool,
  ...FORM_TOOLS,
  setReminderTool,
  watchSiteTool,
  saveSkillTool,
  useSkillTool,
];
export type { FormsHost, Tool, ToolContext, ToolResult } from './types.js';
