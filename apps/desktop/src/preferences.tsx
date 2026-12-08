import { providers, type Provider, type ThinkingEffort } from "./api/types";
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";

export type ThemeMode = "light" | "dark" | "system";
export type Locale = "en" | "de";
export type AiPanelSide = "left" | "right";
export type PromptTemplateMode = "edit" | "formatting" | "chat";
export interface PromptTemplate {
  id: string;
  name: string;
  prompt: string;
  mode: PromptTemplateMode;
  builtin?: "formatHeadingsLists";
}

const STORAGE_KEY = "docpilot-ui-prefs-v1";

const en = {
  "history.title": "Document changes",
  "history.more": "Show older changes",
  "history.style": "Style: {style}",
  "history.defaultStyle": "Default",
  "history.marker": "List: {marker}",
  "history.close": "Close change history",
  "history.loading": "Loading changes…",
  "history.empty": "No AI edits have been applied to this document yet.",
  "history.noChanges": "No document changes were made.",
  "history.retry": "Retry loading history",
  "history.edit": "Edit {num}",
  "history.notRecorded": "Not recorded",
  "history.undone": "Undone",
  "history.undo": "Undo this edit",
  "history.jumpTo": "Show in document",
  "history.undoing": "Undoing…",
  "history.undoSuccess": "The selected edit was undone. Other changes were kept.",
  "history.accepted": "DocPilot edit accepted. Open Document session to review and undo individual changes.",
  "history.before": "Before",
  "history.after": "After",
  "history.inserted": "New content",
  "history.details": "View change",
  "history.closeDetails": "Close change details",
  "history.conflict": "This content has changed since the edit. Undo would overwrite later work.",
  "history.missing": "This edit is not present in the current working copy.",
  "history.commented": "A comment refers to this content. Undo is unavailable to preserve that review.",
  "history.reviewLimit": "The review inventory is too large to verify a safe undo.",
  "activity.label": "AI activity",
  "activity.thinking": "Thinking",
  "activity.compacting": "Compacting conversation",
  "activity.references": "Reading references",
  "activity.more": "+{count} more",
  "activity.action.chat": "Answering",
  "activity.action.edit": "Preparing edits",
  "activity.action.formatting": "Preparing formatting",
  "activity.action.research": "Researching",
  "activity.action.autocomplete": "Writing a continuation",
  "activity.action.skill_draft": "Drafting a skill",
  "activity.action.scratch": "Testing a skill",
  "activity.action.probe": "Checking the provider",
  "history.redo": "Redo this edit",
  "history.redoing": "Redoing…",
  "history.redoSuccess": "The selected edit was applied again. Other changes were kept.",
  "history.redoConflict": "This content has changed since the edit was undone. Redo would overwrite later work.",
  "history.redoMissing": "The place this edit belongs to no longer exists in the working copy.",
  "history.redoCommented": "A comment refers to this content. Redo is unavailable to preserve that review.",
  "history.redoTracked": "Tracked suggestions cannot be restored. Ask DocPilot for this change again.",
  "history.op.replaceText": "Text replacement",
  "history.op.setParagraphStyle": "Paragraph style",
  "history.op.setList": "List formatting",
  "history.op.insertParagraphAfter": "Inserted paragraph",
  "history.op.replaceWithTable": "Table conversion",
  "session.footer": "Document session",
  "session.documentSession": "Document session",
  "session.entries": "{count} changes",
  "session.oneChange": "1 change",
  "session.historyHelp": "Open the changes applied to this document and undo individual edits.",
  "session.estimateHelp": "Current document, writing skill and active conversation, estimated at four characters per token. Request instructions, targets, references and CLI overhead can add tokens.",
  "session.reported": "Last provider report: {input} input tokens, {output} output tokens.",
  "session.retry": "Retry saving decisions",
  "session.compacting": "Compacting conversation…",
  "session.usage": "Context usage",
  "session.unavailable": "Context unavailable",
  "session.context": "Context",
  "session.unknown": "unknown limit",
  "session.tokens": "tokens",
  "session.measuring": "Measuring context…",
  "app.inferenceSettings": "Models & thinking effort",
  "app.inferenceAi": "AI edits & questions",
  "app.inferenceContinuation": "Continuation",
  "app.model": "Model",
  "app.customModel": "Custom model…",
  "app.customModelId": "Custom model ID",
  "app.effort": "Thinking effort",
  "app.providerDefault": "Provider default",
  "app.providerDefaultNamed": "Provider default ({model})",
  "app.modelUnavailable": "{model} — {reason}",
  "app.loginInvalid": "sign-in invalid",
  "app.loginMissing": "not signed in",
  "app.piModelsError": "Pi's model settings could not be read, so suggested models are shown. {detail}",
  "app.modelHint":
    "Choose a suggested model or enter a custom ID. Availability depends on your account and CLI. Choices are saved separately for each provider.",
  "app.effortHint":
    "Lower thinking effort can make short continuations faster. Available levels depend on the model.",
  "app.effort.low": "Low",
  "app.effort.medium": "Medium",
  "app.effort.high": "High",
  "app.effort.xhigh": "Extra high",
  "app.effort.max": "Maximum",
  // App shell & Settings
  "app.skipToContent": "Skip to content",
  "app.loadError": "Could not load DocPilot.",
  "app.retry": "Retry",
  "startup.title": "Starting DocPilot",
  "startup.step.interface": "Loading the interface",
  "startup.step.settings": "Loading settings and the reference folder",
  "startup.step.skill": "Reading your writing skill",
  "startup.step.providers": "Checking installed AI providers",
  "startup.progress": "{done} of {total} steps done",
  "startup.stopped": "Startup stopped",
  "startup.state.pending": "in progress",
  "startup.state.done": "done",
  "startup.state.failed": "failed",
  "startup.slowProviders":
    "This can take a few seconds: DocPilot asks each installed AI provider for its version and sign-in state.",
  "app.backToDocument": "Back to document",
  "app.settings": "Settings",
  "app.setup": "Setup",
  "app.dismissNotice": "Dismiss notification",
  "app.switchToDark": "Switch to dark mode",
  "app.switchToLight": "Switch to light mode",
  "app.switchToDe": "Switch language to Deutsch",
  "app.switchToEn": "Switch language to English",
  "app.tab.general": "General",
  "app.tab.providers": "AI provider",
  "app.tab.skill": "Writing skill",
  "app.tab.references": "Reference sharing",
  "app.tab.templates": "Templates",
  "app.settingsGroup.ai": "AI & writing",
  "app.settingsGroup.interface": "Interface",
  "app.settingsGroup.editor": "Editor & AI assistant",
  "app.defaultProvider": "Default AI provider",
  "app.defaultProviderDesc": "CLI used for document edits, questions and continuations.",
  "app.appearance": "Appearance",
  "app.appearanceDesc": "Switch between light, dark or system theme.",
  "app.theme.light": "Light",
  "app.theme.dark": "Dark",
  "app.theme.system": "System",
  "app.language": "App language",
  "app.languageDesc": "Interface language for menus, labels and prompts.",
  "app.aiPanelSide": "AI assistant position",
  "app.aiPanelSideDesc": "Anchor the AI chat bubble on the left or right edge of the document.",
  "app.side.left": "Left",
  "app.side.right": "Right",
  "app.lang.en": "English",
  "app.lang.de": "Deutsch",
  "app.trackAiChangesDesc":
    "Record accepted AI edits as Word tracked changes by default.",
  "app.autoDisclosure":
    "Automatic suggestions send the complete current document text, the caret context, this document’s conversation history and your approved writing skill to {provider} after a typing pause. Manual continuation sends the same context. Reference sharing must be approved for this provider when a folder is selected.",
  "app.createSkillHeading": "Create a writing skill",
  "app.createSkillDesc":
    "Approve writing and formatting guidance to enable AI.",
  "app.createSkillButton": "Create writing skill",
  "app.referenceSharing": "Reference sharing",
  "app.providerSaveError": "Could not save default provider. {error}",
  "app.skillActivatedNotice": "Writing skill activated · {hash}",

  // ProviderPanel
  "providers.sectionAria": "AI connections",
  "providers.title": "AI connections",
  "providers.description":
    "Install a command-line AI tool, sign in, then check all connections at once. Your company may manage installation for you.",
  "providers.check": "Check connections",
  "providers.checking": "Checking connections…",
  "providers.version": "Version {version}",
  "providers.notInstalled": "Not installed",
  "providers.missingGuide":
    "Install it with this command in PowerShell on Windows or in a terminal on Linux, then sign in and click Check connections. You can also run DocPilot Setup again and select this tool.",
  "providers.installStep": "1. Install",
  "providers.signInStep": "2. Sign in",
  "providers.copyInstall": "Copy install command",
  "providers.signIn": "Sign-in",
  "providers.service": "Service",
  "providers.checkingShort": "checking…",
  "providers.checkingDetail": "Checking connection…",
  "providers.readyDetail": "Connection ready.",
  "providers.piLogins": "Pi logins",
  "providers.piNoLogins": "Pi has no logins. Run pi and use /login.",
  "providers.login.ready": "active",
  "providers.login.invalid": "sign-in invalid",
  "providers.login.not_ready": "not ready",
  "providers.piLoginFix": "Sign in again in a terminal:",
  "providers.copyLoginFix": "Copy sign-in command for {provider}",
  "providers.untestedDetail":
    "Sign in, then click Check connections to qualify this CLI before sending company data.",
  "providers.lastChecked": "Last checked:",
  "providers.never": "Never",
  "providers.copyAuth": "Copy auth command",
  "providers.openTerminal": "Open Terminal",
  "providers.demoTerminalNotice":
    "Demo: no terminal was opened. Use this command in the desktop app.",
  "providers.terminalNotice":
    "Sign in in the terminal, then click Check connections.",
  "providers.updateCli": "Update CLI",
  "providers.updating": "Updating…",
  "providers.updateFinished":
    "Update finished. Click Check connections to verify the updated CLI.",
  "providers.setupGuide": "Run DocPilot Setup again and select this optional AI tool. Setup installs it in the background. On Linux, use your package manager. Return here to sign in and test the connection.",
  "providers.installCli": "Install CLI",
  "providers.manualInstall": "Manual install or update route",
  "providers.windowsInstallNote":
    "Windows installation. On managed computers, ask IT to approve the route.",
  "providers.installRoute": "Install route",
  "providers.installRouteAria": "{provider} install route",
  "providers.route.native": "Native installer",
  "providers.route.script": "Verified script",
  "providers.digestLabel": "IT-approved SHA-256 digest",
  "providers.digestPlaceholder": "Paste the approved digest",
  "providers.digestHelp":
    "The script will run only when its digest matches. No execution-policy changes.",
  "providers.installFinished":
    "Installation finished. Sign in, then click Check connections to qualify this CLI before sending company data.",
  "providers.cancelNotice":
    "Cancellation requested. Refresh status before trying again.",
  "providers.cancelInstall": "Cancel installation",
  "providers.cancelAction": "Cancel connection action",
  "providers.selectLabel": "AI provider",
  "providers.selectAria": "Active AI provider",
  "providers.auth.unknown": "unknown",
  "providers.auth.signed_out": "signed out",
  "providers.auth.signed_in": "signed in",
  "providers.health.untested": "untested",
  "providers.health.ready": "ready",
  "providers.health.offline": "offline",
  "providers.health.quota": "quota",
  "providers.health.policy_blocked": "policy blocked",
  "providers.health.incompatible": "incompatible",

  // Shared controls
  "shared.copyCommand": "Copy command",
  "shared.copying": "Copying…",
  "shared.copied": "Copied",
  "shared.copyUnavailable":
    "Copy is unavailable. Select the text and copy it manually.",
  "shared.budget": "{kb} / 12 KiB recommended",
  "shared.skillSize": "Skill size",
  "shared.reviewBeforeApproval": "Review before approval",
  "shared.skillContentAria": "Writing skill content",
  "shared.preview": "Preview",
  "shared.skillPreviewAria": "Skill preview",
  "shared.refIntro":
    "Choose a folder of sample documents to guide your skill. This is optional. Your files stay read-only.",
  "shared.selectRefDir": "Select Reference Directory",
  "shared.currentRefDir": "Configured directory",
  "shared.noRefDir": "No reference directory selected",
  "shared.unavailableRefDir": "This directory could not be opened. Select it again or choose another directory.",
  "shared.scanning": "Scanning…",
  "shared.clearFolder": "Clear folder",
  "shared.scanSummary": "{files} files scanned · {chunks} chunks indexed",
  "shared.indexedFiles": "Indexed files",
  "shared.fullyIndexed": "Fully indexed",
  "shared.partiallyIndexed": "{percent}% indexed",
  "shared.fileCompleteTitle": "Fully indexed (100%, {chunks} chunks)",
  "shared.filePartialTitle": "{percent}% indexed ({indexed} / {total} characters)",
  "shared.skippedFiles": "{count} files skipped",
  "shared.scanTruncated":
    "The scan reached its limit. Only the files reported above are indexed.",
  "shared.consentPrefix": "I allow ",
  "shared.consentSuffix":
    " to receive approved excerpts from this reference folder for skill generation, scratch tests and document requests. Reference text is untrusted source material.",

  // SkillWizard & SkillManager
  "wizard.title": "Create your writing and formatting skill",
  "wizard.description":
    "Give DocPilot reusable guidance for your company's documents. You review every rule before AI uses it.",
  "wizard.openWithoutAi": "Open a document without AI",
  "wizard.stepsAria": "Skill setup steps",
  "wizard.step.connect": "Connect AI",
  "wizard.step.references": "Reference folder & style",
  "wizard.step.review": "Review & approve",
  "wizard.connectHeading": "Connect an AI tool",
  "wizard.connectBody1":
    "After approval, automatic suggestions send the complete current document text, the caret context, this document’s conversation history and your writing skill to {provider} when you pause typing. Manual continuation uses the same context. Review the named provider and reference sharing in Settings.",
  "wizard.connectBody2":
    "Use an existing account. Signing in and testing a connection are separate steps.",
  "wizard.connectManualHint":
    "Prefer to write your own rules? You can continue without a connection.",
  "wizard.continueToRefs": "Continue to references",
  "wizard.refsHeading": "Choose references and generate your skill",
  "wizard.refsDesc":
    "Use a small folder of representative documents so DocPilot learns your tone, structure and terminology directly from them. Empty folders and manual rules are also supported.",
  "wizard.docLanguage": "Language",
  "wizard.langOption.match": "Match reference documents",
  "wizard.langOption.German": "German",
  "wizard.langOption.English": "English",
  "wizard.langOption.French": "French",
  "wizard.langOption.Italian": "Italian",
  "wizard.extraNotes": "Extra notes (optional)",
  "wizard.extraNotesPlaceholder":
    "Optional: add rules or context not obvious from your reference documents.",
  "wizard.generationNote":
    "Generation sends your language choice, optional notes and any consented reference excerpts to the selected provider. Tone, audience, structure and formatting are inferred from your reference documents, with at least 12 generalized examples.",
  "wizard.warnNotConnected":
    "Test your selected AI connection first, or write the skill manually.",
  "wizard.warnNoConsent":
    "Approve sharing with the selected provider above before generating a skill draft.",
  "wizard.startingProvider": "Starting {provider}…",
  "wizard.cancelGeneration": "Cancel generation",
  "wizard.back": "Back",
  "wizard.writeManually": "Write Manually",
  "wizard.generating": "Generating…",
  "wizard.generateDraft": "Generate Skill Draft",
  "wizard.noDraftError": "The provider did not return a skill draft.",
  "wizard.reviewHeading": "Review and approve your skill",
  "wizard.reviewDesc":
    "Remove names, identifiers and copied passages. Your approved skill is included in every writing request.",
  "wizard.approveActivate": "Approve & Activate Skill",
  "wizard.backToRefs": "Back to references",
  "wizard.scratchTitle": "Test on a scratch paragraph",
  "wizard.scratchDesc":
    "This sends the draft skill and this paragraph to your selected provider. It never changes your document.",
  "wizard.scratchLabel": "Scratch paragraph",
  "wizard.scratchDefault":
    "The result was checked by the reviewer before release.",
  "wizard.scratchNoConsent":
    "Approve reference sharing with this provider before testing.",
  "wizard.approvalNote":
    "Activating confirms that you reviewed and approve these rules.",
  "wizard.regenerate": "Regenerate",
  "wizard.working": "Working…",
  "wizard.cancelRequest": "Cancel request",
  "wizard.activatedNotice": "Writing skill activated.",

  "systemPrompt.title": "System prompt",
  "systemPrompt.optional": "optional",
  "systemPrompt.description":
    "Sent with every AI action in addition to the skill. You can change it at any time without approval. The skill still decides the writing style, and DocPilot's output and safety rules always apply.",
  "systemPrompt.placeholder":
    "For example: Keep suggestions short. Explain each change in one sentence.",
  "systemPrompt.size": "{kb} / 32 KiB",
  "systemPrompt.unsaved":
    "Unsaved changes. The test below already uses this text.",
  "systemPrompt.tooLong": "Shorten the system prompt to 32 KiB or less.",
  "systemPrompt.discard": "Discard changes",
  "systemPrompt.save": "Save system prompt",
  "systemPrompt.saved": "System prompt saved.",
  "systemPrompt.cleared": "System prompt removed.",
  "skillManager.title": "Writing skill",
  "skillManager.description":
    "One approved set of writing and formatting rules, used for every AI action.",
  "skillManager.activeHash": "Active SHA-256",
  "skillManager.activeHashAria": "Active skill hash",
  "skillManager.noApprovedSkill": "No approved skill",
  "skillManager.rollback": "Rollback to previous approved version",
  "skillManager.rollbackConfirm":
    "Discard the unsaved skill edits and restore the previous approved version?",
  "skillManager.rollbackNotice": "Previous approved skill restored.",
  "skillManager.saveActivate": "Save & Activate",
  "skillManager.regenerateConfirm":
    "Discard unsaved skill edits and start a new skill draft?",

  // RecoveryBanner
  "recovery.savedDrafts": "Saved drafts",
  "recovery.savedDraftsDesc":
    "Resume a verified working checkpoint. Edits after that checkpoint are not saved.",
  "recovery.savedCheckpoint": "saved checkpoint",
  "recovery.resumeDraft": "Resume Draft",
  "recovery.draftRecovery": "Draft recovery",
  "recovery.originalsUntouched": "Your original files are untouched.",
  "recovery.reopenHint": "Use Open .docx to reopen the untouched original.",
  "recovery.pending":
    "publication pending: {destination}. Resume the verified checkpoint before publishing again.",
  "recovery.conflict": "destination conflict",

  // EditorWorkspace
  "editor.file": "File",
  "editor.fileMenuAria": "File menu",
  "editor.recoveryCount": "Recovery ({count})",
  "editor.draftsCount": "Drafts ({count})",
  "editor.openDocx": "Open .docx",
  "editor.saveWorkingCheckpoint": "Save working checkpoint",
  "editor.undoEdit": "Undo DocPilot edit",
  "editor.noSavedDrafts": "No saved drafts yet.",
  "editor.yourDocument": "Your document",
  "editor.workingCopy": "Working copy",
  "editor.changesSinceCheckpoint": "Changes since checkpoint",
  "editor.documentStatusAria": "Document status",
  "editor.saveCheckpoint": "Save checkpoint",
  "editor.autoSaveAi": "Auto-save AI changes",
  "editor.autoSaveShort": "Auto-save",
  "editor.autoSaveHelp":
    "Automatically save a working checkpoint after each AI change.",
  "editor.closePromptTitle": "Save changes before closing?",
  "editor.closePromptBody":
    "You have unsaved changes since the last checkpoint. Save them to keep your work, or discard them to revert to the last saved checkpoint.",
  "editor.closeSave": "Save and close",
  "editor.closeDiscard": "Discard and close",
  "editor.closeSaving": "Saving…",
  "editor.closeDiscarding": "Reverting…",
  "editor.saveReviewedCopy": "Save Reviewed Copy",
  "editor.reviewCount": "Review ({count})",
  "editor.ai": "AI",
  "editor.demo": "Demo",
  "editor.demoAria": "Browser demo",
  "editor.demoText":
    "Synthetic documents and simulated AI. Native file validation, CLI execution and disk recovery are available only in the desktop app.",
  "editor.close": "Close",
  "editor.aiOptions": "AI options",
  "editor.blockedAlert":
    "An AI edit could not be safely restored. Saving is blocked. Resume the last verified checkpoint to recover.",
  "editor.blockedConfirm":
    "Discard edits and resume the last verified checkpoint?",
  "editor.resumeVerified": "Resume verified checkpoint",
  "editor.landingTitle": "A clear page for your next document",
  "editor.landingLine1": "Open a .docx file.",
  "editor.landingLine2": "Original files stay untouched.",
  "editor.setupSkill": "Set up writing skill",
  "editor.demoFixtureHint":
    "Browser demo opens the synthetic human-review fixture.",
  "editor.emptyDraftsDesc": "Your saved working checkpoints will appear here.",
  "editor.noDraftsAttention": "No drafts need attention.",
  "editor.editorAria": "Document editor",
  "editor.aiForSelectionAria": "AI for selected text",
  "editor.reviewDialogAria": "Review AI changes",
  "editor.answerDialogAria": "AI response",
  "editor.composerDialogAria": "Inline AI composer",
  "editor.changeOf": "Change {current} of {total}",
  "editor.response": "Response",
  "editor.writeWithAi": "Write with AI",
  "editor.collapseAi": "Collapse AI",
  "editor.noSkillTitle": "Your words, your rules",
  "editor.noSkillDesc":
    "Approve a writing skill to enable AI. Manual editing and saving remain available.",
  "editor.aiModeAria": "AI mode",
  "editor.mode.edit": "Edit",
  "editor.mode.ask": "Ask",
  "editor.formatHeadingsLists": "Format headings & lists",
  "editor.formatPrompt":
    "Format headings and lists consistently using the approved skill.",
  "editor.researchWithRefs": "Research with references",
  "editor.chooseRefFolder": "Choose a reference folder",
  "editor.textToSend": "Action scope",
  "editor.fullDocumentContext":
    "The complete current document text is always sent as context, including unsaved changes. Scope controls which paragraphs the AI may edit.",
  "editor.scope.thisParagraph": "This paragraph",
  "editor.scope.selectedParagraphs": "Selected paragraphs ({count})",
  "editor.scope.chooseBody": "Choose body text",
  "editor.scope.document": "Document (bounded)",
  "editor.selectedExcerpt": "“{excerpt}”",
  "editor.templatePicker": "Prompt templates",
  "editor.templatePlaceholder": "Templates…",
  "templates.heading": "Prompt templates",
  "templates.desc":
    "Create reusable instructions that appear as suggestions in the AI assistant.",
  "templates.name": "Template name",
  "templates.namePlaceholder": "e.g. Tighten wording",
  "templates.mode": "Mode",
  "templates.mode.edit": "Edit",
  "templates.mode.formatting": "Formatting",
  "templates.mode.chat": "Ask",
  "templates.prompt": "Instruction",
  "templates.promptPlaceholder": "Describe what the AI should do…",
  "templates.add": "Add template",
  "templates.save": "Save template",
  "templates.edit": "Edit template",
  "templates.delete": "Delete template",
  "templates.restoreDefault": "Restore default template",
  "templates.empty": "No prompt templates yet.",
  "templates.validation": "Enter both a template name and an instruction.",
  "editor.selectedExcerptHint":
    "Edit previews include the full affected paragraphs.",
  "editor.instruction": "Instruction",
  "editor.instructionAria": "AI instruction",
  "editor.instructionPlaceholder": "Describe the change or ask a question…",
  "editor.trackChanges": "Track AI Changes",
  "editor.showParagraph": "Show paragraph",
  "editor.paragraphRevealError":
    "Paragraph could not be revealed. Choose a fresh body selection.",
  "editor.paragraphRevealReviewError":
    "Paragraph could not be revealed. Its change remains available here.",
  "editor.warnTestConnection":
    "Test the {provider} connection before sending document text.",
  "editor.aiConnectionSettings": "AI connection settings",
  "editor.warnAllowSharing":
    "Allow reference sharing with {provider} to use AI with this folder",
  "editor.reviewSharing": "Review sharing",
  "editor.aiActionsAria": "AI actions for selected text",
  "editor.suggestContinuation": "Suggest continuation · Ctrl+Space",
  "editor.continuationWorking": "Generating a continuation…",
  "editor.continuationNeedsCaret":
    "Place a caret in ordinary body text and try again.",
  "editor.continuationUnavailable":
    "Continuation is unavailable. Check the AI connection in Settings.",
  "editor.retryAutomatic": "Retry automatic suggestions",
  "editor.yourInstruction": "Your instruction",
  "editor.editInstruction": "Edit instruction",
  "editor.editInstructionAria": "Edit AI instruction",
  "editor.updateInstruction": "Update",
  "editor.changeInstruction": "Change instruction",
  "editor.blocksInspected": "{covered} of {total} document blocks inspected.",
  "editor.partialReview": "Partial review.",
  "editor.humanProtected":
    "Human revisions and unsupported paragraphs are protected.",
  "editor.eligibleTargets": "{count} eligible targets",
  "editor.copyResponse": "Copy response",
  "editor.save": "Save",
  "editor.markdownMode": "Markdown input mode",
  "editor.markdownWrite": "Write",
  "editor.markdownPreview": "Preview",
  "editor.markdownNothing": "Nothing to preview yet.",
  "editor.cite": "Cite",
  "editor.citeSelection": "Cite selection in follow-up",
  "editor.citeDocumentSelection": "Cite document selection in follow-up",
  "editor.citationPreview": "Cited text in context",
  "editor.documentQuoteLabel": "From the document:",
  "editor.documentQuoteUnavailable": "This passage can no longer be shown in the document.",
  "editor.citeTooLong": "Selection is too long to cite",
  "editor.shortenSelection": "Shorten selection",
  "editor.citationComment": "Comment on selected text",
  "editor.citationCommentPlaceholder": "Add an optional comment...",
  "editor.citationCommentHint": "Enter to save the comment; Ctrl+Enter to save and send; Shift+Enter for a new line.",
  "editor.citationCommentTooLong": "Comments can contain up to {max} characters.",
  "editor.shortenComment": "Shorten comment",
  "editor.viewCitation": "Show cited text: {label}",
  "editor.editCitationComment": "Edit citation comment",
  "editor.addCitationComment": "Add comment to citation",
  "editor.removeCitation": "Remove citation",
  "editor.citations": "Cited text",
  "editor.followUpAria": "Follow-up question",
  "editor.followUpPlaceholder": "Ask a follow-up… Select text in the answer or document to cite it.",
  "editor.sendFollowUp": "Send follow-up",
  "editor.yourFollowUp": "Your follow-up",
  "editor.chatTitle": "Chat",
  "editor.clearChat": "Clear chat",
  "editor.clearChatConfirm":
    "Clear this document's chat? The AI forgets the conversation. Document changes stay in the change list and can still be undone.",
  "editor.chatHistoryUnavailable": "The earlier chat could not be loaded: {error}",
  "editor.aiAnswer": "AI answer",
  "editor.stopAnswer": "Stop",
  "editor.composerHint": "Enter to send · Shift+Enter for a new line",
  "editor.hintSend": "Send",
  "editor.hintNewLine": "New line",
  "contextFiles.label": "Context files",
  "contextFiles.hint": "Add DOCX or PDF files as reference. Drop them here or press +.",
  "contextFiles.shared": "Their text is sent to {provider} with each chat or edit.",
  "contextFiles.add": "Add DOCX or PDF files to the AI context",
  "contextFiles.addLabel": "Add files",
  "contextFiles.remove": "Remove {name} from the AI context",
  "contextFiles.chipTitle": "{name} · {chars} characters of text",
  "contextFiles.pdfMeta": "PDF · {pages} p.",
  "contextFiles.docxMeta": "DOCX",
  "contextFiles.added": "Added to the AI context: {names}.",
  "contextFiles.rejected": "Not added: {details}",
  "contextFiles.noDocument": "Open a document before adding context files.",
  "contextFiles.dropTitle": "Add to the AI context",
  "contextFiles.dropHint": "Drop DOCX or PDF files. Their text is sent with each chat or edit for this document.",
  "contextFiles.dropUnsupported": "Only DOCX and PDF files can be added.",
  "editor.jumpToLatest": "Jump to latest",
  "editor.answerTiming": "Answered at {time} after {duration}",
  "editor.resizeAi": "Resize AI assistant (double-click to reset)",
  "editor.proposedChangesAria": "Proposed changes",
  "editor.previous": "Previous",
  "editor.next": "Next",
  "editor.allChanges": "All changes ({count})",
  "editor.paragraphNum": "Paragraph {num}",
  "editor.emptyParagraph": "Empty paragraph",
  "editor.emptyParagraphParen": "(Empty paragraph)",
  "editor.beforeStyle": "Before · {style}",
  "editor.proposed": "Proposed",
  "editor.accept": "Accept",
  "editor.reject": "Reject",
  "editor.acceptAll": "Accept all ({count})",
  "editor.rejectAll": "Reject all ({count})",
  "editor.previewChanges": "Preview changes",
  "editor.cancel": "Cancel",
  "editor.cancelledNotice": "Request cancelled. Late results will be ignored.",
  "editor.ctrlEnterHint": "Ctrl+Enter to send",
  "editor.continuationAria": "Continuation suggestion",
  "editor.insertSuggestion": "Insert suggestion",
  "editor.dismissSuggestion": "Dismiss suggestion",
  "editor.sourcesTitle": "Sources for this proposal",
  "editor.newParagraph": "New paragraph · {style}",
  "editor.paragraphStyle": "Paragraph style: {style}",
  "editor.docChanged": "Document changed. Preview again.",
} as const;

export type TranslationKey = keyof typeof en;

const de: Record<TranslationKey, string> = {
  "history.title": "Dokumentänderungen",
  "history.more": "Ältere Änderungen anzeigen",
  "history.style": "Stil: {style}",
  "history.defaultStyle": "Standard",
  "history.marker": "Liste: {marker}",
  "history.close": "Änderungsverlauf schließen",
  "history.loading": "Änderungen werden geladen…",
  "history.empty": "In diesem Dokument wurden noch keine KI-Änderungen übernommen.",
  "history.noChanges": "Es wurden keine Dokumentänderungen vorgenommen.",
  "history.retry": "Verlauf erneut laden",
  "history.edit": "Änderung {num}",
  "history.notRecorded": "Nicht aufgezeichnet",
  "history.undone": "Rückgängig gemacht",
  "history.undo": "Diese Änderung rückgängig machen",
  "history.jumpTo": "Im Dokument anzeigen",
  "history.undoing": "Wird rückgängig gemacht…",
  "history.undoSuccess": "Die ausgewählte Änderung wurde rückgängig gemacht. Andere Änderungen bleiben erhalten.",
  "history.accepted": "DocPilot-Änderung übernommen. Öffnen Sie die Dokumentsitzung, um einzelne Änderungen zu prüfen und rückgängig zu machen.",
  "history.before": "Vorher",
  "history.after": "Nachher",
  "history.inserted": "Neuer Inhalt",
  "history.details": "Änderung anzeigen",
  "history.closeDetails": "Änderungsdetails schließen",
  "history.conflict": "Dieser Inhalt wurde inzwischen geändert. Das Rückgängigmachen würde spätere Arbeit überschreiben.",
  "history.missing": "Diese Änderung ist in der aktuellen Arbeitskopie nicht vorhanden.",
  "history.commented": "Ein Kommentar bezieht sich auf diesen Inhalt. Zum Schutz der Prüfung ist Rückgängigmachen nicht verfügbar.",
  "history.reviewLimit": "Der Prüfverlauf ist zu groß, um ein sicheres Rückgängigmachen zu bestätigen.",
  "activity.label": "KI-Aktivität",
  "activity.thinking": "Denkt nach",
  "activity.compacting": "Unterhaltung wird verdichtet",
  "activity.references": "Referenzen werden gelesen",
  "activity.more": "+{count} weitere",
  "activity.action.chat": "Beantwortet",
  "activity.action.edit": "Bereitet Änderungen vor",
  "activity.action.formatting": "Bereitet Formatierung vor",
  "activity.action.research": "Recherchiert",
  "activity.action.autocomplete": "Schreibt eine Fortsetzung",
  "activity.action.skill_draft": "Entwirft einen Skill",
  "activity.action.scratch": "Testet einen Skill",
  "activity.action.probe": "Prüft den Anbieter",
  "history.redo": "Diese Änderung wiederherstellen",
  "history.redoing": "Wird wiederhergestellt…",
  "history.redoSuccess": "Die ausgewählte Änderung wurde wiederhergestellt. Andere Änderungen bleiben erhalten.",
  "history.redoConflict": "Dieser Inhalt wurde seit dem Rückgängigmachen geändert. Das Wiederherstellen würde spätere Arbeit überschreiben.",
  "history.redoMissing": "Die Stelle dieser Änderung ist in der Arbeitskopie nicht mehr vorhanden.",
  "history.redoCommented": "Ein Kommentar bezieht sich auf diesen Inhalt. Zum Schutz der Prüfung ist Wiederherstellen nicht verfügbar.",
  "history.redoTracked": "Nachverfolgte Änderungsvorschläge lassen sich nicht wiederherstellen. Bitten Sie DocPilot erneut um diese Änderung.",
  "history.op.replaceText": "Text ersetzt",
  "history.op.setParagraphStyle": "Absatzstil",
  "history.op.setList": "Listenformatierung",
  "history.op.insertParagraphAfter": "Absatz eingefügt",
  "history.op.replaceWithTable": "In Tabelle umgewandelt",
  "session.footer": "Dokumentsitzung",
  "session.documentSession": "Dokumentsitzung",
  "session.entries": "{count} Änderungen",
  "session.oneChange": "1 Änderung",
  "session.historyHelp": "Angewendete Dokumentänderungen öffnen und einzelne Änderungen rückgängig machen.",
  "session.estimateHelp": "Aktuelles Dokument, Schreib-Skill und Gespräch, geschätzt mit vier Zeichen pro Token. Anweisungen, Ziele, Referenzen und CLI-Daten können weitere Token belegen.",
  "session.reported": "Letzte Anbietermeldung: {input} Eingabe-Token, {output} Ausgabe-Token.",
  "session.retry": "Entscheidungen erneut speichern",
  "session.compacting": "Gespräch wird komprimiert…",
  "session.usage": "Kontextbelegung",
  "session.unavailable": "Kontext nicht verfügbar",
  "session.context": "Kontext",
  "session.unknown": "unbekanntes Limit",
  "session.tokens": "Token",
  "session.measuring": "Kontext wird berechnet…",
  "app.inferenceSettings": "Modelle & Denkaufwand",
  "app.inferenceAi": "KI-Bearbeitung & Fragen",
  "app.inferenceContinuation": "Fortsetzung",
  "app.model": "Modell",
  "app.customModel": "Eigenes Modell…",
  "app.customModelId": "Eigene Modell-ID",
  "app.effort": "Denkaufwand",
  "app.providerDefault": "Anbieterstandard",
  "app.providerDefaultNamed": "Anbieterstandard ({model})",
  "app.modelUnavailable": "{model} – {reason}",
  "app.loginInvalid": "Anmeldung ungültig",
  "app.loginMissing": "nicht angemeldet",
  "app.piModelsError": "Pis Modelleinstellungen konnten nicht gelesen werden, daher werden vorgeschlagene Modelle angezeigt. {detail}",
  "app.modelHint":
    "Ein vorgeschlagenes Modell wählen oder eine eigene ID eingeben. Die Verfügbarkeit hängt von Ihrem Konto und CLI ab. Die Auswahl wird je Anbieter gespeichert.",
  "app.effortHint":
    "Weniger Denkaufwand kann kurze Fortsetzungen beschleunigen. Verfügbare Stufen hängen vom Modell ab.",
  "app.effort.low": "Niedrig",
  "app.effort.medium": "Mittel",
  "app.effort.high": "Hoch",
  "app.effort.xhigh": "Sehr hoch",
  "app.effort.max": "Maximal",
  // App shell & Settings
  "app.skipToContent": "Zum Inhalt springen",
  "app.loadError": "DocPilot konnte nicht geladen werden.",
  "app.retry": "Erneut versuchen",
  "startup.title": "DocPilot wird gestartet",
  "startup.step.interface": "Oberfläche wird geladen",
  "startup.step.settings": "Einstellungen und Referenzordner werden geladen",
  "startup.step.skill": "Schreib-Skill wird gelesen",
  "startup.step.providers": "Installierte KI-Anbieter werden geprüft",
  "startup.progress": "{done} von {total} Schritten erledigt",
  "startup.stopped": "Start angehalten",
  "startup.state.pending": "läuft",
  "startup.state.done": "erledigt",
  "startup.state.failed": "fehlgeschlagen",
  "startup.slowProviders":
    "Das kann einige Sekunden dauern: DocPilot fragt jeden installierten KI-Anbieter nach Version und Anmeldestatus.",
  "app.backToDocument": "Zurück zum Dokument",
  "app.settings": "Einstellungen",
  "app.setup": "Einrichtung",
  "app.dismissNotice": "Hinweis schließen",
  "app.switchToDark": "Zum Dunkelmodus wechseln",
  "app.switchToLight": "Zum Hellmodus wechseln",
  "app.switchToDe": "Sprache auf Deutsch umstellen",
  "app.switchToEn": "Sprache auf Englisch umstellen",
  "app.tab.general": "Allgemein",
  "app.tab.providers": "KI-Anbieter",
  "app.tab.skill": "Schreib-Skill",
  "app.tab.references": "Referenzfreigabe",
  "app.tab.templates": "Vorlagen",
  "app.settingsGroup.ai": "KI & Schreiben",
  "app.settingsGroup.interface": "Oberfläche",
  "app.settingsGroup.editor": "Editor & KI-Assistent",
  "app.defaultProvider": "Standard-KI-Anbieter",
  "app.defaultProviderDesc": "CLI für Dokumentbearbeitungen, Fragen und Fortsetzungen.",
  "app.appearance": "Darstellung",
  "app.appearanceDesc": "Zwischen hellem, dunklem oder System-Design wechseln.",
  "app.theme.light": "Hell",
  "app.theme.dark": "Dunkel",
  "app.theme.system": "System",
  "app.language": "App-Sprache",
  "app.languageDesc": "Sprache der Oberfläche für Menüs, Beschriftungen und Hinweise.",
  "app.aiPanelSide": "Position des KI-Assistenten",
  "app.aiPanelSideDesc": "KI-Chatblase links oder rechts am Dokumentrand verankern.",
  "app.side.left": "Links",
  "app.side.right": "Rechts",
  "app.lang.en": "English",
  "app.lang.de": "Deutsch",
  "app.trackAiChangesDesc":
    "Übernommene KI-Änderungen standardmäßig als Word-Änderungsnachverfolgung aufzeichnen.",
  "app.autoDisclosure":
    "Automatische Vorschläge senden bei einer Tipp-Pause den vollständigen aktuellen Dokumenttext, den Kontext der Cursorposition, den Gesprächsverlauf dieses Dokuments und Ihren freigegebenen Schreib-Skill an {provider}. Manuelle Fortsetzungen senden denselben Kontext. Bei ausgewähltem Ordner muss die Referenzfreigabe für diesen Anbieter genehmigt sein.",
  "app.createSkillHeading": "Schreib-Skill erstellen",
  "app.createSkillDesc":
    "Genehmigen Sie Schreib- und Formatierungsregeln, um KI zu aktivieren.",
  "app.createSkillButton": "Schreib-Skill erstellen",
  "app.referenceSharing": "Referenzfreigabe",
  "app.providerSaveError":
    "Standard-Anbieter konnte nicht gespeichert werden. {error}",
  "app.skillActivatedNotice": "Schreib-Skill aktiviert · {hash}",

  // ProviderPanel
  "providers.sectionAria": "KI-Verbindungen",
  "providers.title": "KI-Verbindungen",
  "providers.description":
    "Installieren Sie ein KI-Kommandozeilentool, melden Sie sich an und prüfen Sie anschließend alle Verbindungen gleichzeitig. Ihre IT kann die Installation für Sie verwalten.",
  "providers.check": "Verbindungen prüfen",
  "providers.checking": "Verbindungen werden geprüft…",
  "providers.version": "Version {version}",
  "providers.notInstalled": "Nicht installiert",
  "providers.missingGuide":
    "Installieren Sie es mit diesem Befehl in PowerShell unter Windows oder in einem Terminal unter Linux. Melden Sie sich danach an und klicken Sie auf „Verbindungen prüfen“. Alternativ können Sie DocPilot Setup erneut ausführen und dieses Tool auswählen.",
  "providers.installStep": "1. Installieren",
  "providers.signInStep": "2. Anmelden",
  "providers.copyInstall": "Installationsbefehl kopieren",
  "providers.signIn": "Anmeldung",
  "providers.service": "Dienst",
  "providers.checkingShort": "prüfe…",
  "providers.checkingDetail": "Verbindung wird geprüft…",
  "providers.readyDetail": "Verbindung bereit.",
  "providers.piLogins": "Pi-Anmeldungen",
  "providers.piNoLogins": "Pi hat keine Anmeldungen. Führen Sie pi aus und nutzen Sie /login.",
  "providers.login.ready": "aktiv",
  "providers.login.invalid": "Anmeldung ungültig",
  "providers.login.not_ready": "nicht bereit",
  "providers.piLoginFix": "Im Terminal erneut anmelden:",
  "providers.copyLoginFix": "Anmeldebefehl für {provider} kopieren",
  "providers.untestedDetail":
    "Melden Sie sich an und klicken Sie auf „Verbindungen prüfen“, um diese CLI vor dem Senden von Firmendaten zu prüfen.",
  "providers.lastChecked": "Zuletzt geprüft:",
  "providers.never": "Nie",
  "providers.copyAuth": "Anmeldebefehl kopieren",
  "providers.openTerminal": "Terminal öffnen",
  "providers.demoTerminalNotice":
    "Demo: Es wurde kein Terminal geöffnet. Verwenden Sie diesen Befehl in der Desktop-App.",
  "providers.terminalNotice":
    "Melden Sie sich im Terminal an und klicken Sie danach auf „Verbindungen prüfen“.",
  "providers.updateCli": "CLI aktualisieren",
  "providers.updating": "Wird aktualisiert…",
  "providers.updateFinished":
    "Aktualisierung abgeschlossen. Klicken Sie auf „Verbindungen prüfen“, um die aktualisierte CLI zu prüfen.",
  "providers.setupGuide": "Starte DocPilot Setup erneut und wähle dieses optionale KI-Tool aus. Setup installiert es im Hintergrund. Unter Linux verwende deinen Paketmanager. Melde dich danach hier an und teste die Verbindung.",
  "providers.installCli": "CLI installieren",
  "providers.manualInstall": "Manuelle Installation oder Aktualisierung",
  "providers.windowsInstallNote":
    "Windows-Installation. Auf verwalteten Computern lassen Sie den Installationsweg bitte von der IT freigeben.",
  "providers.installRoute": "Installationsweg",
  "providers.installRouteAria": "{provider} Installationsweg",
  "providers.route.native": "Nativer Installer",
  "providers.route.script": "Geprüftes Skript",
  "providers.digestLabel": "Von der IT freigegebener SHA-256-Prüfwert",
  "providers.digestPlaceholder": "Freigegebenen Prüfwert einfügen",
  "providers.digestHelp":
    "Das Skript wird nur ausgeführt, wenn der Prüfwert übereinstimmt. Keine Änderung der Ausführungsrichtlinie.",
  "providers.installFinished":
    "Installation abgeschlossen. Melden Sie sich an und klicken Sie auf „Verbindungen prüfen“, um diese CLI zu prüfen.",
  "providers.cancelNotice":
    "Abbruch angefordert. Aktualisieren Sie den Status, bevor Sie es erneut versuchen.",
  "providers.cancelInstall": "Installation abbrechen",
  "providers.cancelAction": "Verbindungsaktion abbrechen",
  "providers.selectLabel": "KI-Anbieter",
  "providers.selectAria": "Aktiver KI-Anbieter",
  "providers.auth.unknown": "unbekannt",
  "providers.auth.signed_out": "abgemeldet",
  "providers.auth.signed_in": "angemeldet",
  "providers.health.untested": "ungeprüft",
  "providers.health.ready": "bereit",
  "providers.health.offline": "offline",
  "providers.health.quota": "Limit erreicht",
  "providers.health.policy_blocked": "blockiert",
  "providers.health.incompatible": "inkompatibel",

  // Shared controls
  "shared.copyCommand": "Befehl kopieren",
  "shared.copying": "Kopiere…",
  "shared.copied": "Kopiert",
  "shared.copyUnavailable":
    "Kopieren ist nicht verfügbar. Markieren Sie den Text und kopieren Sie ihn manuell.",
  "shared.budget": "{kb} / 12 KiB empfohlen",
  "shared.skillSize": "Skill-Größe",
  "shared.reviewBeforeApproval": "Vor der Freigabe prüfen",
  "shared.skillContentAria": "Inhalt des Schreib-Skills",
  "shared.preview": "Vorschau",
  "shared.skillPreviewAria": "Skill-Vorschau",
  "shared.refIntro":
    "Wählen Sie einen Ordner mit Beispieldokumenten als Vorlage für Ihren Skill. Dies ist optional. Ihre Dateien bleiben schreibgeschützt.",
  "shared.selectRefDir": "Referenzordner auswählen",
  "shared.currentRefDir": "Eingerichteter Ordner",
  "shared.noRefDir": "Kein Referenzordner ausgewählt",
  "shared.unavailableRefDir": "Dieser Ordner konnte nicht geöffnet werden. Wählen Sie ihn erneut oder einen anderen Ordner aus.",
  "shared.scanning": "Wird durchsucht…",
  "shared.clearFolder": "Ordner entfernen",
  "shared.scanSummary":
    "{files} Dateien gescannt · {chunks} Abschnitte indexiert",
  "shared.indexedFiles": "Indexierte Dateien",
  "shared.fullyIndexed": "Vollständig indexiert",
  "shared.partiallyIndexed": "{percent} % indexiert",
  "shared.fileCompleteTitle": "Vollständig indexiert (100 %, {chunks} Abschnitte)",
  "shared.filePartialTitle": "{percent} % indexiert ({indexed} / {total} Zeichen)",
  "shared.skippedFiles": "{count} Dateien übersprungen",
  "shared.scanTruncated":
    "Der Scan hat sein Limit erreicht. Nur die oben aufgeführten Dateien sind indexiert.",
  "shared.consentPrefix": "Ich erlaube ",
  "shared.consentSuffix":
    ", freigegebene Auszüge aus diesem Referenzordner für die Skill-Erstellung, Probetests und Dokumentanfragen zu erhalten. Referenztexte gelten als nicht vertrauenswürdiges Quellenmaterial.",

  // SkillWizard & SkillManager
  "wizard.title": "Schreib- und Formatierungs-Skill erstellen",
  "wizard.description":
    "Geben Sie DocPilot wiederverwendbare Vorgaben für Ihre Firmendokumente. Sie prüfen jede Regel, bevor die KI sie nutzt.",
  "wizard.openWithoutAi": "Dokument ohne KI öffnen",
  "wizard.stepsAria": "Schritte zur Skill-Einrichtung",
  "wizard.step.connect": "KI verbinden",
  "wizard.step.references": "Referenzordner & Stil",
  "wizard.step.review": "Prüfen & freigeben",
  "wizard.connectHeading": "KI-Tool verbinden",
  "wizard.connectBody1":
    "Nach der Freigabe senden automatische Vorschläge bei einer Tipp-Pause den vollständigen aktuellen Dokumenttext, den Kontext der Cursorposition, den Gesprächsverlauf dieses Dokuments und Ihren Schreib-Skill an {provider}. Manuelle Fortsetzungen nutzen denselben Kontext. Prüfen Sie Anbieter und Referenzfreigabe in den Einstellungen.",
  "wizard.connectBody2":
    "Verwenden Sie ein bestehendes Konto. Anmeldung und Verbindungstest sind getrennte Schritte.",
  "wizard.connectManualHint":
    "Möchten Sie eigene Regeln schreiben? Sie können auch ohne Verbindung fortfahren.",
  "wizard.continueToRefs": "Weiter zu Referenzen",
  "wizard.refsHeading": "Referenzen wählen und Skill erstellen",
  "wizard.refsDesc":
    "Wählen Sie einen kleinen Ordner mit typischen Dokumenten, damit DocPilot Ton, Struktur und Terminologie direkt daraus lernt. Leere Ordner und manuelle Regeln werden ebenfalls unterstützt.",
  "wizard.docLanguage": "Sprache",
  "wizard.langOption.match": "An Referenzdokumente anpassen",
  "wizard.langOption.German": "Deutsch",
  "wizard.langOption.English": "Englisch",
  "wizard.langOption.French": "Französisch",
  "wizard.langOption.Italian": "Italienisch",
  "wizard.extraNotes": "Zusätzliche Hinweise (optional)",
  "wizard.extraNotesPlaceholder":
    "Optional: Regeln oder Kontext ergänzen, die aus den Referenzdokumenten nicht direkt hervorgehen.",
  "wizard.generationNote":
    "Bei der Erstellung werden Ihre Sprachauswahl, optionale Hinweise und freigegebene Referenzauszüge an den gewählten Anbieter gesendet. Ton, Zielgruppe, Struktur und Formatierung werden aus den Referenzdokumenten abgeleitet, inklusive mindestens 12 verallgemeinerten Beispielen.",
  "wizard.warnNotConnected":
    "Prüfen Sie zuerst die gewählte KI-Verbindung oder schreiben Sie den Skill manuell.",
  "wizard.warnNoConsent":
    "Genehmigen Sie oben die Freigabe für den gewählten Anbieter, bevor Sie einen Entwurf erstellen.",
  "wizard.startingProvider": "{provider} wird gestartet…",
  "wizard.cancelGeneration": "Erstellung abbrechen",
  "wizard.back": "Zurück",
  "wizard.writeManually": "Manuell schreiben",
  "wizard.generating": "Wird erstellt…",
  "wizard.generateDraft": "Skill-Entwurf erstellen",
  "wizard.noDraftError": "Der Anbieter hat keinen Skill-Entwurf zurückgegeben.",
  "wizard.reviewHeading": "Skill prüfen und freigeben",
  "wizard.reviewDesc":
    "Entfernen Sie Namen, Kennungen und kopierte Passagen. Ihr freigegebener Skill wird bei jeder Schreibanfrage mitgesendet.",
  "wizard.approveActivate": "Freigeben & Skill aktivieren",
  "wizard.backToRefs": "Zurück zu Referenzen",
  "wizard.scratchTitle": "An einem Beispielabsatz testen",
  "wizard.scratchDesc":
    "Sendet den Skill-Entwurf und diesen Absatz an den gewählten Anbieter. Ihr Dokument wird dabei nicht verändert.",
  "wizard.scratchLabel": "Beispielabsatz",
  "wizard.scratchDefault":
    "Das Ergebnis wurde vor der Freigabe vom Prüfer kontrolliert.",
  "wizard.scratchNoConsent":
    "Genehmigen Sie die Referenzfreigabe für diesen Anbieter vor dem Testen.",
  "wizard.approvalNote":
    "Mit der Aktivierung bestätigen Sie, dass Sie diese Regeln geprüft und freigegeben haben.",
  "wizard.regenerate": "Neu erstellen",
  "wizard.working": "Arbeitet…",
  "wizard.cancelRequest": "Anfrage abbrechen",
  "wizard.activatedNotice": "Schreib-Skill aktiviert.",

  "systemPrompt.title": "Systemprompt",
  "systemPrompt.optional": "optional",
  "systemPrompt.description":
    "Wird bei jeder KI-Aktion zusätzlich zum Skill mitgesendet. Sie können ihn jederzeit ohne Freigabe ändern. Der Skill bestimmt weiterhin den Schreibstil, und die Ausgabe- und Sicherheitsregeln von DocPilot gelten immer.",
  "systemPrompt.placeholder":
    "Zum Beispiel: Vorschläge kurz halten. Jede Änderung in einem Satz begründen.",
  "systemPrompt.size": "{kb} / 32 KiB",
  "systemPrompt.unsaved":
    "Nicht gespeicherte Änderungen. Der Test unten verwendet bereits diesen Text.",
  "systemPrompt.tooLong": "Kürzen Sie den Systemprompt auf höchstens 32 KiB.",
  "systemPrompt.discard": "Änderungen verwerfen",
  "systemPrompt.save": "Systemprompt speichern",
  "systemPrompt.saved": "Systemprompt gespeichert.",
  "systemPrompt.cleared": "Systemprompt entfernt.",
  "skillManager.title": "Schreib-Skill",
  "skillManager.description":
    "Ein freigegebener Satz an Schreib- und Formatierungsregeln für jede KI-Aktion.",
  "skillManager.activeHash": "Aktiver SHA-256",
  "skillManager.activeHashAria": "Aktiver Skill-Hash",
  "skillManager.noApprovedSkill": "Kein freigegebener Skill",
  "skillManager.rollback": "Auf vorherige freigegebene Version zurücksetzen",
  "skillManager.rollbackConfirm":
    "Ungespeicherte Änderungen am Skill verwerfen und die vorherige freigegebene Version wiederherstellen?",
  "skillManager.rollbackNotice":
    "Vorherige freigegebene Skill-Version wiederhergestellt.",
  "skillManager.saveActivate": "Speichern & aktivieren",
  "skillManager.regenerateConfirm":
    "Ungespeicherte Änderungen verwerfen und einen neuen Skill-Entwurf starten?",

  // RecoveryBanner
  "recovery.savedDrafts": "Gespeicherte Entwürfe",
  "recovery.savedDraftsDesc":
    "Setzen Sie einen geprüften Zwischenstand fort. Änderungen nach diesem Zwischenstand sind nicht gespeichert.",
  "recovery.savedCheckpoint": "gespeicherter Zwischenstand",
  "recovery.resumeDraft": "Entwurf fortsetzen",
  "recovery.draftRecovery": "Entwurfswiederherstellung",
  "recovery.originalsUntouched": "Ihre Originaldateien bleiben unverändert.",
  "recovery.reopenHint":
    "Nutzen Sie „.docx öffnen“, um das unveränderte Original neu zu öffnen.",
  "recovery.pending":
    "Veröffentlichung ausstehend: {destination}. Setzen Sie den geprüften Zwischenstand fort, bevor Sie erneut speichern.",
  "recovery.conflict": "Zielkonflikt",

  // EditorWorkspace
  "editor.file": "Datei",
  "editor.fileMenuAria": "Dateimenü",
  "editor.recoveryCount": "Wiederherstellung ({count})",
  "editor.draftsCount": "Entwürfe ({count})",
  "editor.openDocx": ".docx öffnen",
  "editor.saveWorkingCheckpoint": "Zwischenstand speichern",
  "editor.undoEdit": "DocPilot-Änderung rückgängig",
  "editor.noSavedDrafts": "Noch keine gespeicherten Entwürfe.",
  "editor.yourDocument": "Ihr Dokument",
  "editor.workingCopy": "Arbeitskopie",
  "editor.changesSinceCheckpoint": "Änderungen seit Zwischenstand",
  "editor.documentStatusAria": "Dokumentstatus",
  "editor.saveCheckpoint": "Zwischenstand sichern",
  "editor.autoSaveAi": "KI-Änderungen automatisch speichern",
  "editor.autoSaveShort": "Auto-Speichern",
  "editor.autoSaveHelp":
    "Nach jeder KI-Änderung automatisch einen Zwischenstand sichern.",
  "editor.closePromptTitle": "Änderungen vor dem Schließen speichern?",
  "editor.closePromptBody":
    "Es gibt ungespeicherte Änderungen seit dem letzten Zwischenstand. Speichern Sie sie oder verwerfen Sie sie, um zum letzten gespeicherten Zwischenstand zurückzukehren.",
  "editor.closeSave": "Speichern & schließen",
  "editor.closeDiscard": "Verwerfen & schließen",
  "editor.closeSaving": "Wird gespeichert…",
  "editor.closeDiscarding": "Wird verworfen…",
  "editor.saveReviewedCopy": "Geprüfte Kopie speichern",
  "editor.reviewCount": "Prüfen ({count})",
  "editor.ai": "KI",
  "editor.demo": "Demo",
  "editor.demoAria": "Browser-Demo",
  "editor.demoText":
    "Synthetische Dokumente und simulierte KI. Native Dateiprüfung, CLI-Ausführung und Wiederherstellung stehen nur in der Desktop-App zur Verfügung.",
  "editor.close": "Schließen",
  "editor.aiOptions": "KI-Optionen",
  "editor.blockedAlert":
    "Eine KI-Änderung konnte nicht sicher wiederhergestellt werden. Das Speichern ist gesperrt. Setzen Sie den letzten geprüften Zwischenstand fort.",
  "editor.blockedConfirm":
    "Änderungen verwerfen und den letzten geprüften Zwischenstand laden?",
  "editor.resumeVerified": "Geprüften Zwischenstand laden",
  "editor.landingTitle": "Eine freie Seite für Ihr nächstes Dokument",
  "editor.landingLine1": "Öffne eine .docx-Datei.",
  "editor.landingLine2": "Originaldateien bleiben unverändert.",
  "editor.setupSkill": "Schreib-Skill einrichten",
  "editor.demoFixtureHint":
    "Die Browser-Demo öffnet das synthetische Beispieldokument.",
  "editor.emptyDraftsDesc":
    "Ihre gespeicherten Zwischenstände erscheinen hier.",
  "editor.noDraftsAttention": "Keine Entwürfe erfordern Aufmerksamkeit.",
  "editor.editorAria": "Dokumenteditor",
  "editor.aiForSelectionAria": "KI für markierten Text",
  "editor.reviewDialogAria": "KI-Änderungen prüfen",
  "editor.answerDialogAria": "KI-Antwort",
  "editor.composerDialogAria": "Inline-KI-Eingabe",
  "editor.changeOf": "Änderung {current} von {total}",
  "editor.response": "Antwort",
  "editor.writeWithAi": "Mit KI schreiben",
  "editor.collapseAi": "KI schließen",
  "editor.noSkillTitle": "Ihre Worte, Ihre Regeln",
  "editor.noSkillDesc":
    "Genehmigen Sie einen Schreib-Skill, um KI zu aktivieren. Manuelles Bearbeiten und Speichern bleiben verfügbar.",
  "editor.aiModeAria": "KI-Modus",
  "editor.mode.edit": "Bearbeiten",
  "editor.mode.ask": "Fragen",
  "editor.formatHeadingsLists": "Überschriften & Listen formatieren",
  "editor.formatPrompt":
    "Formatiere Überschriften und Listen konsistent gemäß dem freigegebenen Skill.",
  "editor.researchWithRefs": "Mit Referenzen recherchieren",
  "editor.chooseRefFolder": "Referenzordner wählen",
  "editor.textToSend": "Aktionsbereich",
  "editor.fullDocumentContext":
    "Der vollständige aktuelle Dokumenttext wird immer als Kontext gesendet, einschließlich ungespeicherter Änderungen. Der Bereich bestimmt, welche Absätze die KI bearbeiten darf.",
  "editor.scope.thisParagraph": "Dieser Absatz",
  "editor.scope.selectedParagraphs": "Markierte Absätze ({count})",
  "editor.scope.chooseBody": "Textabsatz wählen",
  "editor.scope.document": "Dokument (begrenzt)",
  "editor.selectedExcerpt": "„{excerpt}“",
  "editor.templatePicker": "Prompt-Vorlagen",
  "editor.templatePlaceholder": "Vorlagen…",
  "templates.heading": "Prompt-Vorlagen",
  "templates.desc":
    "Erstellen Sie wiederverwendbare Anweisungen, die im KI-Assistenten als Vorschläge erscheinen.",
  "templates.name": "Name der Vorlage",
  "templates.namePlaceholder": "z. B. Prägnanter formulieren",
  "templates.mode": "Modus",
  "templates.mode.edit": "Bearbeiten",
  "templates.mode.formatting": "Formatierung",
  "templates.mode.chat": "Fragen",
  "templates.prompt": "Anweisung",
  "templates.promptPlaceholder": "Beschreiben Sie, was die KI tun soll…",
  "templates.add": "Vorlage hinzufügen",
  "templates.save": "Vorlage speichern",
  "templates.edit": "Vorlage bearbeiten",
  "templates.delete": "Vorlage löschen",
  "templates.restoreDefault": "Standardvorlage wiederherstellen",
  "templates.empty": "Noch keine Prompt-Vorlagen vorhanden.",
  "templates.validation": "Bitte geben Sie einen Namen und eine Anweisung ein.",
  "editor.selectedExcerptHint":
    "Änderungsvorschauen umfassen die vollständigen betroffenen Absätze.",
  "editor.instruction": "Anweisung",
  "editor.instructionAria": "KI-Anweisung",
  "editor.instructionPlaceholder":
    "Änderung beschreiben oder eine Frage stellen…",
  "editor.trackChanges": "KI-Änderungen nachverfolgen",
  "editor.showParagraph": "Absatz anzeigen",
  "editor.paragraphRevealError":
    "Der Absatz konnte nicht angezeigt werden. Wählen Sie eine neue Textstelle.",
  "editor.paragraphRevealReviewError":
    "Der Absatz konnte nicht angezeigt werden. Die vorgeschlagene Änderung bleibt hier verfügbar.",
  "editor.warnTestConnection":
    "Prüfen Sie zuerst die {provider}-Verbindung, bevor Dokumenttext gesendet wird.",
  "editor.aiConnectionSettings": "KI-Verbindungseinstellungen",
  "editor.warnAllowSharing":
    "Erlauben Sie die Referenzfreigabe für {provider}, um KI mit diesem Ordner zu nutzen",
  "editor.reviewSharing": "Freigabe prüfen",
  "editor.aiActionsAria": "KI-Aktionen für ausgewählten Text",
  "editor.suggestContinuation": "Fortsetzung vorschlagen · Strg+Leertaste",
  "editor.continuationWorking": "Fortsetzung wird erstellt…",
  "editor.continuationNeedsCaret":
    "Setzen Sie den Cursor in einen normalen Textabsatz und versuchen Sie es erneut.",
  "editor.continuationUnavailable":
    "Fortsetzung nicht verfügbar. Prüfen Sie die KI-Verbindung in den Einstellungen.",
  "editor.retryAutomatic": "Automatische Vorschläge erneut aktivieren",
  "editor.yourInstruction": "Ihre Anweisung",
  "editor.editInstruction": "Anweisung bearbeiten",
  "editor.editInstructionAria": "KI-Anweisung bearbeiten",
  "editor.updateInstruction": "Aktualisieren",
  "editor.changeInstruction": "Anweisung ändern",
  "editor.blocksInspected": "{covered} von {total} Dokumentblöcken geprüft.",
  "editor.partialReview": "Teilprüfung.",
  "editor.humanProtected":
    "Menschliche Überarbeitungen und nicht unterstützte Absätze sind geschützt.",
  "editor.eligibleTargets": "{count} bearbeitbare Absätze",
  "editor.copyResponse": "Antwort kopieren",
  "editor.save": "Speichern",
  "editor.markdownMode": "Markdown-Eingabemodus",
  "editor.markdownWrite": "Schreiben",
  "editor.markdownPreview": "Vorschau",
  "editor.markdownNothing": "Noch nichts zur Vorschau.",
  "editor.cite": "Zitieren",
  "editor.citeSelection": "Auswahl in Rückfrage zitieren",
  "editor.citeDocumentSelection": "Dokumentauswahl in Rückfrage zitieren",
  "editor.citationPreview": "Zitierter Text im Zusammenhang",
  "editor.documentQuoteLabel": "Aus dem Dokument:",
  "editor.documentQuoteUnavailable": "Diese Stelle lässt sich im Dokument nicht mehr anzeigen.",
  "editor.citeTooLong": "Auswahl ist zu lang zum Zitieren",
  "editor.shortenSelection": "Auswahl kürzen",
  "editor.citationComment": "Kommentar zum ausgewählten Text",
  "editor.citationCommentPlaceholder": "Optionalen Kommentar hinzufügen …",
  "editor.citationCommentHint": "Eingabe speichert den Kommentar; Strg+Eingabe speichert und sendet; Umschalt+Eingabe für eine neue Zeile.",
  "editor.citationCommentTooLong": "Kommentare dürfen höchstens {max} Zeichen enthalten.",
  "editor.shortenComment": "Kommentar kürzen",
  "editor.viewCitation": "Zitierten Text anzeigen: {label}",
  "editor.editCitationComment": "Zitat-Kommentar bearbeiten",
  "editor.addCitationComment": "Kommentar zum Zitat hinzufügen",
  "editor.removeCitation": "Zitat entfernen",
  "editor.citations": "Zitierter Text",
  "editor.followUpAria": "Rückfrage",
  "editor.followUpPlaceholder": "Rückfrage stellen … Text in Antwort oder Dokument markieren, um ihn zu zitieren.",
  "editor.sendFollowUp": "Rückfrage senden",
  "editor.yourFollowUp": "Ihre Rückfrage",
  "editor.chatTitle": "Chat",
  "editor.clearChat": "Chat leeren",
  "editor.clearChatConfirm":
    "Chat dieses Dokuments leeren? Die KI vergisst das Gespräch. Dokumentänderungen bleiben in der Änderungsliste und lassen sich weiterhin rückgängig machen.",
  "editor.chatHistoryUnavailable": "Der bisherige Chat konnte nicht geladen werden: {error}",
  "editor.aiAnswer": "KI-Antwort",
  "editor.stopAnswer": "Stoppen",
  "editor.composerHint": "Eingabe zum Senden · Umschalt+Eingabe für neue Zeile",
  "editor.hintSend": "Senden",
  "editor.hintNewLine": "Neue Zeile",
  "contextFiles.label": "Kontextdateien",
  "contextFiles.hint": "DOCX- oder PDF-Dateien als Referenz hinzufügen. Hierher ziehen oder + drücken.",
  "contextFiles.shared": "Ihr Text wird bei jedem Chat und jeder Bearbeitung an {provider} gesendet.",
  "contextFiles.add": "DOCX- oder PDF-Dateien zum KI-Kontext hinzufügen",
  "contextFiles.addLabel": "Dateien hinzufügen",
  "contextFiles.remove": "{name} aus dem KI-Kontext entfernen",
  "contextFiles.chipTitle": "{name} · {chars} Zeichen Text",
  "contextFiles.pdfMeta": "PDF · {pages} S.",
  "contextFiles.docxMeta": "DOCX",
  "contextFiles.added": "Zum KI-Kontext hinzugefügt: {names}.",
  "contextFiles.rejected": "Nicht hinzugefügt: {details}",
  "contextFiles.noDocument": "Öffnen Sie ein Dokument, bevor Sie Kontextdateien hinzufügen.",
  "contextFiles.dropTitle": "Zum KI-Kontext hinzufügen",
  "contextFiles.dropHint": "DOCX- oder PDF-Dateien ablegen. Ihr Text wird bei jedem Chat und jeder Bearbeitung dieses Dokuments gesendet.",
  "contextFiles.dropUnsupported": "Nur DOCX- und PDF-Dateien können hinzugefügt werden.",
  "editor.jumpToLatest": "Zur neuesten Nachricht",
  "editor.answerTiming": "Beantwortet um {time} nach {duration}",
  "editor.resizeAi": "Größe des KI-Assistenten ändern (Doppelklick setzt zurück)",
  "editor.proposedChangesAria": "Vorgeschlagene Änderungen",
  "editor.previous": "Zurück",
  "editor.next": "Weiter",
  "editor.allChanges": "Alle Änderungen ({count})",
  "editor.paragraphNum": "Absatz {num}",
  "editor.emptyParagraph": "Leerer Absatz",
  "editor.emptyParagraphParen": "(Leerer Absatz)",
  "editor.beforeStyle": "Vorher · {style}",
  "editor.proposed": "Vorschlag",
  "editor.accept": "Übernehmen",
  "editor.reject": "Verwerfen",
  "editor.acceptAll": "Alle übernehmen ({count})",
  "editor.rejectAll": "Alle verwerfen ({count})",
  "editor.previewChanges": "Änderungen prüfen",
  "editor.cancel": "Abbrechen",
  "editor.cancelledNotice":
    "Anfrage abgebrochen. Verspätete Ergebnisse werden ignoriert.",
  "editor.ctrlEnterHint": "Strg+Eingabe zum Senden",
  "editor.continuationAria": "Fortsetzungsvorschlag",
  "editor.insertSuggestion": "Vorschlag einfügen",
  "editor.dismissSuggestion": "Vorschlag verwerfen",
  "editor.sourcesTitle": "Quellen für diesen Vorschlag",
  "editor.newParagraph": "Neuer Absatz · {style}",
  "editor.paragraphStyle": "Absatzformat: {style}",
  "editor.docChanged": "Dokument geändert. Bitte Vorschau erneut erstellen.",
};

const catalogs: Record<Locale, Record<TranslationKey, string>> = { en, de };

export interface InferenceProfile {
  model: string;
  thinkingEffort: ThinkingEffort | "";
}
export type InferencePurpose = "ai" | "continuation";
type InferenceProfiles = Record<
  Provider,
  Record<InferencePurpose, InferenceProfile>
>;
export const thinkingEfforts: ThinkingEffort[] = [
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
];
export function inferenceProfiles(value?: unknown): InferenceProfiles {
  const profiles = {} as InferenceProfiles;
  for (const provider of providers) {
    profiles[provider] = {} as Record<InferencePurpose, InferenceProfile>;
    for (const purpose of ["ai", "continuation"] as const) {
      const profile = (value as InferenceProfiles | undefined)?.[provider]?.[
        purpose
      ];
      profiles[provider][purpose] = {
        model:
          typeof profile?.model === "string" &&
          profile.model.length <= 128 &&
          !/[\u0000-\u001f\u007f]/u.test(profile.model)
            ? profile.model
            : "",
        thinkingEffort: thinkingEfforts.includes(
          profile?.thinkingEffort as ThinkingEffort,
        )
          ? profile!.thinkingEffort
          : "",
      };
    }
  }
  return profiles;
}
export function inferenceParams(profile: InferenceProfile) {
  return {
    model: profile.model.trim() || undefined,
    thinkingEffort: profile.thinkingEffort || undefined,
  };
}

export function defaultPromptTemplates(): PromptTemplate[] {
  return [
    {
      id: "builtin-format-headings-lists",
      name: "",
      prompt: "",
      mode: "formatting",
      builtin: "formatHeadingsLists",
    },
  ];
}

export function resolvePromptTemplate(
  template: PromptTemplate,
  t: (key: TranslationKey) => string,
): PromptTemplate {
  if (template.builtin === "formatHeadingsLists") {
    return {
      ...template,
      name: template.name.trim() || t("editor.formatHeadingsLists"),
      prompt: template.prompt.trim() || t("editor.formatPrompt"),
    };
  }
  return template;
}

function sanitizePromptTemplates(value: unknown): PromptTemplate[] {
  if (!Array.isArray(value)) return defaultPromptTemplates();
  const seen = new Set<string>();
  const out: PromptTemplate[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Partial<PromptTemplate>;
    if (typeof rec.id !== "string" || !rec.id.trim() || rec.id.length > 128 || seen.has(rec.id)) {
      continue;
    }
    const mode: PromptTemplateMode =
      rec.mode === "edit" || rec.mode === "formatting" || rec.mode === "chat"
        ? rec.mode
        : "edit";
    const builtin = rec.builtin === "formatHeadingsLists" ? "formatHeadingsLists" : undefined;
    const name = typeof rec.name === "string" ? rec.name.slice(0, 120) : "";
    const prompt = typeof rec.prompt === "string" ? rec.prompt.slice(0, 4000) : "";
    if (!builtin && (!name.trim() || !prompt.trim())) continue;
    seen.add(rec.id);
    out.push({ id: rec.id, name, prompt, mode, ...(builtin ? { builtin } : {}) });
  }
  return out;
}

interface StoredPrefs {
  inference: InferenceProfiles;
  theme: ThemeMode;
  locale: Locale;
  trackAiChanges: boolean;
  autoSaveAiChanges: boolean;
  aiPanelSide: AiPanelSide;
  promptTemplates: PromptTemplate[];
}

function loadPrefs(): StoredPrefs {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<StoredPrefs>;
      return {
        theme:
          parsed.theme === "dark" ||
          parsed.theme === "light" ||
          parsed.theme === "system"
            ? parsed.theme
            : "light",
        locale:
          parsed.locale === "de" || parsed.locale === "en"
            ? parsed.locale
            : "en",
        trackAiChanges: parsed.trackAiChanges !== false,
        autoSaveAiChanges: parsed.autoSaveAiChanges !== false,
        aiPanelSide: parsed.aiPanelSide === "left" ? "left" : "right",
        promptTemplates: sanitizePromptTemplates(parsed.promptTemplates),
        inference: inferenceProfiles(parsed.inference),
      };
    }
  } catch {
    // Ignore unavailable storage (e.g. restricted browser contexts).
  }
  return {
    theme: "light",
    locale: "en",
    trackAiChanges: true,
    autoSaveAiChanges: true,
    aiPanelSide: "right",
    promptTemplates: defaultPromptTemplates(),
    inference: inferenceProfiles(),
  };
}

function savePrefs(prefs: StoredPrefs) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage quota / restriction errors.
  }
}

export function resolveTheme(theme: ThemeMode): "light" | "dark" {
  if (theme === "dark" || theme === "light") return theme;
  if (
    typeof window !== "undefined" &&
    window.matchMedia?.("(prefers-color-scheme: dark)").matches
  ) {
    return "dark";
  }
  return "light";
}

/** Applies the stored theme and language to the document before the first render, so the
 *  startup screen does not flash the default theme. */
export function applyStoredAppearance() {
  const { theme, locale } = loadPrefs();
  document.documentElement.dataset.theme = resolveTheme(theme);
  document.documentElement.lang = locale;
}

interface PreferencesValue {
  inference: InferenceProfiles;
  setInference: (
    provider: Provider,
    purpose: InferencePurpose,
    profile: InferenceProfile,
  ) => void;
  theme: ThemeMode;
  resolvedTheme: "light" | "dark";
  setTheme: (theme: ThemeMode) => void;
  locale: Locale;
  setLocale: (locale: Locale) => void;
  trackAiChanges: boolean;
  setTrackAiChanges: (trackAiChanges: boolean) => void;
  autoSaveAiChanges: boolean;
  setAutoSaveAiChanges: (autoSaveAiChanges: boolean) => void;
  aiPanelSide: AiPanelSide;
  setAiPanelSide: (aiPanelSide: AiPanelSide) => void;
  promptTemplates: PromptTemplate[];
  setPromptTemplates: (
    next: PromptTemplate[] | ((prev: PromptTemplate[]) => PromptTemplate[]),
  ) => void;
  t: (key: TranslationKey, vars?: Record<string, string | number>) => string;
}

const PreferencesContext = createContext<PreferencesValue | null>(null);

export function PreferencesProvider({ children }: { children: ReactNode }) {
  const [prefs, setPrefs] = useState<StoredPrefs>(() => loadPrefs());
  const [resolvedTheme, setResolvedTheme] = useState<"light" | "dark">(() =>
    resolveTheme(loadPrefs().theme),
  );

  useEffect(() => {
    savePrefs(prefs);
  }, [prefs]);

  useEffect(() => {
    const update = () => {
      const next = resolveTheme(prefs.theme);
      setResolvedTheme(next);
      document.documentElement.dataset.theme = next;
    };
    update();
    if (prefs.theme !== "system" || !window.matchMedia) return;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, [prefs.theme]);

  useEffect(() => {
    document.documentElement.lang = prefs.locale;
  }, [prefs.locale]);

  const value = useMemo<PreferencesValue>(() => {
    const catalog = catalogs[prefs.locale];
    return {
      inference: prefs.inference,
      setInference: (provider, purpose, profile) =>
        setPrefs((old) => ({
          ...old,
          inference: {
            ...old.inference,
            [provider]: { ...old.inference[provider], [purpose]: profile },
          },
        })),
      theme: prefs.theme,
      resolvedTheme,
      setTheme: (theme) => setPrefs((old) => ({ ...old, theme })),
      locale: prefs.locale,
      setLocale: (locale) => setPrefs((old) => ({ ...old, locale })),
      trackAiChanges: prefs.trackAiChanges,
      setTrackAiChanges: (trackAiChanges) =>
        setPrefs((old) => ({ ...old, trackAiChanges })),
      autoSaveAiChanges: prefs.autoSaveAiChanges,
      setAutoSaveAiChanges: (autoSaveAiChanges) =>
        setPrefs((old) => ({ ...old, autoSaveAiChanges })),
      aiPanelSide: prefs.aiPanelSide,
      setAiPanelSide: (aiPanelSide) =>
        setPrefs((old) => ({ ...old, aiPanelSide })),
      promptTemplates: prefs.promptTemplates,
      setPromptTemplates: (next) =>
        setPrefs((old) => ({
          ...old,
          promptTemplates:
            typeof next === "function" ? next(old.promptTemplates) : next,
        })),
      t: (key, vars) => {
        let text = catalog[key];
        if (vars) {
          for (const [k, v] of Object.entries(vars)) {
            text = text.replaceAll(`{${k}}`, String(v));
          }
        }
        return text;
      },
    };
  }, [prefs, resolvedTheme]);

  return (
    <PreferencesContext.Provider value={value}>
      {children}
    </PreferencesContext.Provider>
  );
}

export function usePreferences(): PreferencesValue {
  const ctx = useContext(PreferencesContext);
  if (!ctx) {
    throw new Error("usePreferences must be used within PreferencesProvider");
  }
  return ctx;
}
