import { askUserTool } from './ask.js';
import { readAttachmentTool } from './attachments.js';
import {
  editCodeTool,
  exportFileTool,
  readCodeTool,
  runCodeTool,
  writeProjectTool,
} from './code.js';
import { calculateTool } from './calc.js';
import { listFilesTool, searchCodeTool } from './codebase.js';
import { analyzeDataTool } from './data.js';
import { chartTool } from './chart.js';
import { imageTool } from './image.js';
import { documentTool } from './document.js';
import { FORM_TOOLS } from './forms.js';
import { pdfTool } from './pdf.js';
import { planTool, planUpdateTool } from './plan.js';
import { presentationTool } from './presentation.js';
import { setReminderTool, watchSiteTool } from './radar.js';
import { comingUpTool, whatsappInboxTool } from './whatsapp.js';
import { SYSTEM_TOOLS } from './system.js';
import { forgetTool, rememberTool, saveSkillTool, searchChatsTool, useSkillTool } from './skills.js';
import { routineAddTool, routineListTool, routinePauseTool } from './routines.js';
import { calendarAddTool, driveUploadTool, emailDraftTool } from './google.js';
import { githubPushTool } from './github.js';
import { spreadsheetTool } from './spreadsheet.js';
import { studyPackTool } from './study.js';
import type { Tool } from './types.js';
import { fetchPageTool, researchTool, webSearchTool } from './web.js';

// Deliberately missing: deleting files, sending email/messages, payments. Those tools must not exist.
export const TOOLS: Tool[] = [
  planTool,
  planUpdateTool,
  askUserTool,
  readAttachmentTool,
  calculateTool,
  webSearchTool,
  researchTool,
  fetchPageTool,
  presentationTool,
  documentTool,
  pdfTool,
  spreadsheetTool,
  chartTool,
  imageTool,
  studyPackTool,
  writeProjectTool,
  runCodeTool,
  readCodeTool,
  listFilesTool,
  searchCodeTool,
  analyzeDataTool,
  editCodeTool,
  exportFileTool,
  ...FORM_TOOLS,
  setReminderTool,
  watchSiteTool,
  whatsappInboxTool,
  comingUpTool,
  ...SYSTEM_TOOLS,
  saveSkillTool,
  useSkillTool,
  rememberTool,
  forgetTool,
  searchChatsTool,
  routineAddTool,
  routineListTool,
  routinePauseTool,
  emailDraftTool,
  calendarAddTool,
  driveUploadTool,
  githubPushTool,
];
export type { FormsHost, Tool, ToolContext, ToolResult } from './types.js';
