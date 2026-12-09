'use client';

import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from 'react';

import { FilePreview } from '@/components/features/intake/FilePreview';
import { ImportedPartsCard } from '@/components/features/intake/ImportedPartsCard';
import { ProcessReviewCard } from '@/components/features/intake/ProcessReviewCard';
import { ReportCard } from '@/components/features/intake/ReportCard';
import { WorkPicker } from '@/components/features/intake/WorkPicker';
import { BomPanel } from '@/components/features/workspace/BomPanel';
import { AskOptions, ChangeCard, type UndoRefusal } from '@/components/features/workspace/ChangeCard';
import { CostWorkspace } from '@/components/features/workspace/CostWorkspace';
import { ChatView, ViewCard } from '@/components/features/workspace/GeneratedView';
import { MiniMI } from '@/components/features/workspace/MiniMI';
import { PartSwitcher } from '@/components/features/workspace/PartSwitcher';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { AlertTriangle, ArrowUp, Box, CheckCircle2, ChevronDown, Crosshair, FileText, Globe, Image as ImageIcon, Layers, Loader2, Mic, MoreHorizontal, Pencil, Plus, Search, Square, Upload, X } from '@/components/ui/icons';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { cadUploadsApi } from '@/lib/api/cad-uploads';
import { costStudioTurnsApi, type ShownFeatures } from '@/lib/api/cost-studio-turns';
import { drawingReadingsApi } from '@/lib/api/drawing-readings';
import { useFactories } from '@/lib/api/hooks/useFx';
import { mhrKeys, useMHRRegions } from '@/lib/api/hooks/useMHR';
import { useProcessCalculatorMappings } from '@/lib/api/hooks/useProcessCalculatorMappings';
import { rawMaterialsListQuery, statedMaterialMatch, useRawMaterials } from '@/lib/api/hooks/useRawMaterials';
import { intakePlansApi, type AssemblyPartContext, type PickedWork, type PlanDecisionFrom, type WrittenAssemblyPlan, type WrittenPlan } from '@/lib/api/intake-plans';
import { mhrApi } from '@/lib/api/mhr';
import { PROCESS_MATERIALS, materialPickerQuery } from '@/lib/features/material-picker-query';
import { isCostedProcessGroup, processGroupOptionsFrom } from '@/lib/features/process-group';
import { useDictation } from '@/lib/hooks/useDictation';
import { intakeApi } from '@/lib/intake/api';
import { planForPart } from '@/lib/intake/assembly';
import { answerQuestion, approveProcesses, askQuestion, createPlanned, sayOnce, startBuild, stopBuild, tellPlan, type BuildDeps } from '@/lib/intake/build';
import type { Answer, Entry, Option } from '@/lib/intake/conversation';
import { withDictation } from '@/lib/intake/dictation';
import { chatTitle, intakeChats, intakeDraft } from '@/lib/intake/draft';
import { before, dropsBuild, whyNotEditable, type UserEntry } from '@/lib/intake/edit';
import { ASK_PLACEHOLDER, DEFAULT_INTAKE_MODE, INTAKE_BOX, INTAKE_MODES, INTAKE_SEND, intakeModeFrom, intakeModeOf, type IntakeMode } from '@/lib/intake/modes';
import { partsCardBom, partsCardStep } from '@/lib/intake/parts-card';
import { pastedNames, pasteIsOfFiles } from '@/lib/intake/paste';
import { FIRST_HELD_TICK, placeholderAt, STILL_PLACEHOLDER, TYPING } from '@/lib/intake/placeholder';
import {
  carriesFiles, costable, fileFacts, INTAKE_ACCEPT, intakeFileKind, isPicture, planBlockers, refusedFiles, shapeSummary, tolerancesSummary, type IntakePlan, type PlanPart,
} from '@/lib/intake/plan';
import { stopPlanner } from '@/lib/intake/planner';
import { passedBy } from '@/lib/intake/process-review';
import { beginIntake, runIntake } from '@/lib/intake/run';
import { CONFIGURED_START, NOWHERE, planAt, regionOfPlan, startIn } from '@/lib/intake/start-in';
import { isOnePartStep, stepMaterial } from '@/lib/intake/step-file';
import { cutBack, holdsIn, putBack, takeBack, type TakenBack } from '@/lib/intake/take-back';
import { useKeptChats } from '@/lib/intake/use-kept-chats';
import { cn } from '@/lib/utils';
import { sendToAgent, stopAgent, undoChange, type AgentDeps } from '@/lib/workspace/agent';
import { aboutWords } from '@/lib/workspace/features';
import { inChat, viewsOf, type ViewEntry } from '@/lib/workspace/view';
import { shownPart, workspaceParts } from '@/lib/workspace/workspace';

import { ChatMenu, ChatTitleEdit } from './ChatMenu';

const SELECT = 'h-9 w-full rounded-md border border-input bg-background px-2 text-sm text-foreground disabled:opacity-60';
/**
 * A choice of the prompt's that is kept: as chosen in this session, and until then what the browser remembers from the last one.
 * Everything on the page that shows it follows a change (`subscribe`), and it is remembered for next time.
 */
function rememberedChoice(key: string) {
  const changed = `intake-choice:${key}`;
  let chosen: string | null = null;
  const remembered = (): string => { try { return localStorage.getItem(key) ?? ''; } catch { return ''; } };
  return {
    now: (): string => chosen ?? remembered(),
    choose: (value: string) => {
      chosen = value;
      try { localStorage.setItem(key, value); } catch { /* the choice is simply not remembered */ }
      window.dispatchEvent(new Event(changed));
    },
    subscribe: (notify: () => void) => {
      window.addEventListener(changed, notify);
      window.addEventListener('storage', notify);
      return () => { window.removeEventListener(changed, notify); window.removeEventListener('storage', notify); };
    },
  };
}
/** Where the last parts were made: what Build offers first when it asks, and what Plan's form starts with. */
const madeInChoice = rememberedChoice('intake.location');
/** What the prompt does with what it is given: build, plan or ask. */
const modeChoice = rememberedChoice('intake.mode');
const modeNow = () => intakeModeFrom(modeChoice.now());
/** Whether Plan mode's planner may search the public web while it plans: on until the person switches it off. */
// The draft's setters are the store's own, so what is typed and added outlives the page (lib/intake/draft.ts).
const { setNote, setFiles } = intakeDraft;
const ANSWER_PLACEHOLDER = 'Type your answer, or choose above';
const REVIEW_PLACEHOLDER = 'Review the processes above, then approve them';
const PART_PLACEHOLDER = 'Ask about this part, or say what to change';
const PLAN_PLACEHOLDER = 'Check the plan above, then click Create project';
const WRITTEN_PLAN_PLACEHOLDER = 'Type what to change in the plan, or click Create project';
const PLANNER_PLACEHOLDER = 'Say what to do next';
const wholeNumber = (text: string): number | null => { const n = Number(text.replace(/,/g, '')); return text.trim() !== '' && Number.isInteger(n) && n > 0 ? n : null; };
/** A production life in years as the cost request takes it (0.1 to 100); anything else is "not stated". */
const yearsOf = (text: string): number | null => { const n = Number(text); return text.trim() !== '' && n >= 0.1 && n <= 100 ? n : null; };

/**
 * The New page's intake: drop drawings, pictures of parts, STEP files or a zip, and say what the job is. It is a conversation
 * (lib/intake/build.ts): each drawing is read by the vision model, what the person's own words already state is taken, and what a
 * cost still needs is asked one question at a time, each with the likeliest answers for this part (one recommended), the person's
 * own answer, and Next. The mode menu changes what happens then. Build creates the project and costs the parts at once. Plan shows
 * the plan (project, BOM, each part with its material, size and process) to check and correct, and one click creates it. Ask
 * answers a question and creates nothing. Every cost comes from the existing engines.
 */
export function IntakeBox({ title = 'What do you want to cost?' }: { title?: ReactNode }) {
  const queryClient = useQueryClient();
  const router = useRouter();
  // Kept outside the page: still there after a visit elsewhere in the app. The server and the first paint show an empty prompt.
  const { note, files, thread, working, stopping, build } = useSyncExternalStore(intakeDraft.subscribe, intakeDraft.get, () => intakeDraft.empty);
  // The browser keeps the signed-in person's chats, so a reload brings back what was typed, added and said.
  const kept = useKeptChats();
  // "Open in new tab" on a chat leads here with the chat named in the address: it is opened, and the address goes back to /new.
  useEffect(() => {
    const chat = kept ? new URLSearchParams(window.location.search).get('chat') : null;
    if (chat) void intakeChats.open(chat).then(() => { router.replace('/new'); });
  }, [kept, router]);
  /** The open chat as the list has it (its given title, its pin), once something was sent in it. */
  const chats = useSyncExternalStore(intakeChats.subscribe, intakeChats.get, () => intakeChats.none);
  const listed = chats.find(c => c.id === intakeChats.openId());
  const [renaming, setRenaming] = useState(false);
  /**
   * A sent message that is being edited (its pencil was pressed): it is in the prompt box, and the conversation is shown as it was
   * before it. The page stays as it is, with a made part still beside the chat: the conversation is cut back only when the message
   * is sent again (take-back.ts). It is being edited while the message is still in the conversation and may still be edited.
   */
  const [taken, setTaken] = useState<{ back: TakenBack; mode: IntakeMode } | null>(null);
  const editing = taken !== null && holdsIn(taken.back, { thread, working, build }) ? taken.back : null;
  /** The conversation as it is shown, and as the box sends into it. */
  const shown = useMemo(() => (editing ? before(thread, editing.entry.id) : thread), [editing, thread]);
  /** Plan mode's plan, once everything was asked: the person's to check and correct before anything is created. It goes with its own message while that is edited. */
  const dropped = editing !== null && dropsBuild(thread, editing.entry.id);
  // The fixed questions end in a form to check. The planner's plan is written in the conversation, and corrected by typing.
  const plan = build?.review === 'ready' && !build.planner && !dropped ? build.plan : null;
  /** The regions of the country the plan's parts are made in: the form offers them when the country has any. */
  const { data: planRegions = [] } = useMHRRegions(plan?.location ?? '');
  /** Plan mode's planner is making this plan (planner.ts): what is typed goes to it. */
  const planning = build?.planner !== undefined && !dropped;
  /** The planner's plan waits: it is created with Create project, or corrected by typing. */
  const writtenReady = planning && build.review === 'ready';
  /** The prompt takes input: no plan is waiting to be checked and the conversation is not busy. */
  const idle = plan === null && !working;
  /** The question the build is waiting on, if any. */
  const open = shown.find((e): e is Extract<Entry, { kind: 'question' }> => e.kind === 'question' && e.answer === null);
  /** A build waits for the OK on its review of processes: nothing else is started from the box meanwhile. */
  const reviewing = build != null && !planning && shown.some(e => e.kind === 'processes' && e.from === 'build' && !e.approved);
  // What the conversation made stays beside it, as a preview beside a chat: the page does not leave for the part's own page. The
  // parts come from the conversation's results, so a chat opened again shows them again.
  const parts = useMemo(() => workspaceParts(shown), [shown]);
  const [chosenPart, setChosenPart] = useState<string | null>(null);
  /** The part the box speaks about. While the message a part was made from is edited there is none, and that part stays in view (`beside`). */
  const part = shownPart(parts, chosenPart);
  const madeSoFar = useMemo(() => workspaceParts(thread), [thread]);
  /** The BOM a CAD file was put in, by the latest result that imported one: beside the chat it is shown as a BOM, not as one part. */
  /** A CAD file a build is importing or has imported first: its BOM is beside the chat from then on, before any result. */
  const importing = build?.made?.cad !== undefined && !dropped ? build.made : null;
  const importedBom = useMemo(() => {
    if (importing) return { projectId: importing.projectId, bomId: importing.bomId };
    const result = [...shown].reverse().find((e): e is Extract<Entry, { kind: 'result' }> => e.kind === 'result');
    return result && result.result.cadImported > 0 ? { projectId: result.result.projectId, bomId: result.result.bomId } : null;
  }, [shown, importing]);
  /** The BOM whose parts the chat shows as a card under the build's steps: a CAD file's, or the parts made from drawings. */
  const cardBom = useMemo(() => partsCardBom(shown, importing), [shown, importing]);
  // The file's parts are created, and later costed, one after the other: while that goes on the BOM beside the chat is read again
  // every few seconds (less often the larger it is), and once more when the work pauses or ends, so each part and each cost shows
  // as it arrives.
  const livingBom = importing && working ? importing.bomId : null;
  useEffect(() => {
    if (!livingBom) return undefined;
    const again = (): void => {
      void queryClient.invalidateQueries({ queryKey: ['bom-items', 'list', livingBom] });
      void queryClient.invalidateQueries({ queryKey: ['bom', 'detail', livingBom] });
    };
    let timer: ReturnType<typeof setTimeout>;
    const turn = (): void => {
      again();
      const rows = queryClient.getQueryData<{ items?: unknown[] }>(['bom-items', 'list', livingBom])?.items?.length ?? 0;
      timer = setTimeout(turn, Math.min(30_000, Math.max(4_000, rows * 100)));
    };
    timer = setTimeout(turn, 4_000);
    return () => { clearTimeout(timer); again(); };
  }, [livingBom, queryClient]);
  /** A part pressed in that BOM: its Manufacturing Intelligence is shown in the panel until the person goes back to the BOM. */
  const [fromBom, setFromBom] = useState<string | null>(null);
  /** BOMs and parts of the organization's own work picked to compare with (the + menu): sent with the next message. */
  const [picked, setPicked] = useState<PickedWork[]>([]);
  const [picking, setPicking] = useState(false);
  /** A file added or sent, opened to look at (FilePreview). */
  const [previewing, setPreviewing] = useState<File | null>(null);
  const beside = part ?? shownPart(madeSoFar, chosenPart);
  /** What the 3D model beside the chat lights up, and of which part. `at` is when the chat last set it (a press in the preview keeps it). */
  const [shownIn, setShownIn] = useState<{ itemId: string; shown: ShownFeatures; at: number } | null>(null);
  /** When the person last asked for a part to be shown in the preview (a part of an imported file, opened from its box): a narrow screen turns to it. */
  const [previewAsked, setPreviewAsked] = useState(0);
  /** The view the chat composed that the panel shows, and of which part; none: the panel shows the part's applied cost. `at` is when it was opened. */
  const [openView, setOpenView] = useState<{ itemId: string; id: number; at: number } | null>(null);
  const showView = (itemId: string, id: number | null): void => { setOpenView(id === null ? null : { itemId, id, at: Date.now() }); };
  /** A message typed now is about the part that was made: no file is being added, no question of the build is open, no plan waits, and the build is not still on its way to the part's cost. */
  const aboutPart = part !== null && files.length === 0 && !open && plan === null && !(build?.made !== undefined && !dropped);
  const [typedWhy, setTypedWhy] = useState<string | null>(null);
  const [refused, setRefused] = useState<string[]>([]);
  const picker = useRef<HTMLInputElement>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);

  const { data: factories } = useFactories();
  // Known only in the browser (its storage): the server renders the menus with no choice, and the page shows the remembered ones.
  const mode = useSyncExternalStore(modeChoice.subscribe, modeNow, () => DEFAULT_INTAKE_MODE);
  /** What is typed goes to the planner: no file is being added (a file starts a job of its own). */
  const toPlanner = planning && files.length === 0;
  const stillPlaceholder = plan ? PLAN_PLACEHOLDER : open ? ANSWER_PLACEHOLDER : reviewing ? REVIEW_PLACEHOLDER : toPlanner ? (writtenReady ? WRITTEN_PLAN_PLACEHOLDER : PLANNER_PLACEHOLDER)
    : aboutPart ? PART_PLACEHOLDER : mode === 'ask' ? ASK_PLACEHOLDER : STILL_PLACEHOLDER;
  useTypedPlaceholder(textarea, idle && note === '' && mode !== 'ask' && thread.length === 0, stillPlaceholder);
  const { data: catalog } = useProcessCalculatorMappings({ limit: 1000 });
  // Only process groups that have a cost engine are offered and planned with: a part given one that has none is created and never costed.
  const groups = useMemo(() => processGroupOptionsFrom(catalog?.mappings).filter(isCostedProcessGroup), [catalog]);

  // The box grows with what is typed, up to a few lines.
  useEffect(() => {
    const box = textarea.current;
    if (!box) return;
    box.style.height = '56px';
    box.style.height = `${Math.min(Math.max(box.scrollHeight, 56), 180)}px`;
  }, [note]);

  const add = useCallback((dropped: FileList | File[]) => {
    const all = Array.from(dropped);
    const taken = all.filter(file => intakeFileKind(file.name) !== null);
    setFiles(current => [...current, ...taken.filter(file => !current.some(have => have.name === file.name))]);
    setRefused(all.filter(file => intakeFileKind(file.name) === null).map(file => file.name));
  }, []);

  const dragging = useFileDrop(idle, add);
  // A copied picture is "image.png" every time: pasted files are named apart from the ones already there before they are added.
  usePastedFiles(idle, useCallback((pasted: File[]) => {
    const names = pastedNames(pasted, files.map(file => file.name));
    add(pasted.map((file, i) => { const name = names[i] ?? file.name; return name === file.name ? file : new File([file], name, { type: file.type, lastModified: file.lastModified }); }));
  }, [add, files]));
  const saidBefore = useRef('');
  const dictation = useDictation(useCallback((heard: string) => { setNote(withDictation(saidBefore.current, heard)); }, []));
  const stopDictation = dictation.stop;
  useEffect(() => { if (!idle) stopDictation(); }, [idle, stopDictation]);

  // The conversation keeps to the page's foot as it grows, where the prompt is.
  const foot = useRef<HTMLDivElement>(null);
  useEffect(() => { if (thread.length > 0) foot.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }, [thread]);

  /** The regions of a country, read once and kept: empty for a country costed with one set of rates, and when they cannot be read. */
  const regionsOf = (location: string) => queryClient.query({ queryKey: [...mhrKeys.all, 'regions', location], queryFn: () => mhrApi.getRegions(location), staleTime: 1000 * 60 * 30 }).catch(() => []);
  /** What a build calls: the page's own catalogs and the app's existing endpoints. */
  const buildDeps = (): BuildDeps => ({
    read: async (file, said) => (await drawingReadingsApi.read(file, said)).reading,
    groups,
    locations: (factories ?? []).map(f => f.location),
    grades: async processGroup => {
      const list = await queryClient.query(rawMaterialsListQuery(materialPickerQuery({ processGroup, group: PROCESS_MATERIALS })));
      return [...new Set(list.items.map(m => m.material))].sort((a, b) => a.localeCompare(b));
    },
    matchMaterial: statedMaterialMatch,
    madeIn: madeInChoice.now(),
    // A new job is costed in the starting country and region (start-in.ts) without being asked: its regions are read first.
    startIn: async () => {
      const list = factories ?? [];
      return list.some(f => f.location === CONFIGURED_START.location) ? startIn(list, await regionsOf(CONFIGURED_START.location)) : NOWHERE;
    },
    brief: async (said, places) => (await drawingReadingsApi.brief({ said, places })).brief,
    // A pick the stated material rules out comes back empty with the reason: it is said in the chat, once.
    pick: async request => { const got = await drawingReadingsApi.pick(request); if (got.ruledOut) sayOnce(got.ruledOut); return got.picks; },
    // Before the questions, how each part could be made is reasoned from its drawing and its 3D model, and put to the person to review.
    processOptions: (said, known, sent) => drawingReadingsApi.processOptions(said, known, sent),
    title: async (said, about) => (await drawingReadingsApi.title({ said, about })).title,
    planner: intakePlansApi.turn,
    // Web research is part of Plan (up to 5 searches a plan): there is no switch for it.
    webResearch: true,
    // A zip or STEP file in Plan is read before anything is created, and planned from its own parts.
    holdCad: file => cadUploadsApi.startHeld(file),
    cadUpload: uploadId => cadUploadsApi.get(uploadId),
    // The drawings a pack holds beside its models are read, once each, and what each states is told to the planner with its part.
    readDrawings: uploadId => cadUploadsApi.readDrawings(uploadId),
    // A zip or STEP file in Build is imported first, so its parts and their 3D models stand beside the chat while the planner asks.
    importCad: (bomId, file) => cadUploadsApi.start(bomId, file),
    begin: (planned, onEvent) => beginIntake(planned, intakeApi, onEvent).finally(() => { void queryClient.invalidateQueries({ queryKey: ['projects'] }); }),
    onePartStep: isOnePartStep,
    stepMaterial,
    create: async (made, byName, onEvent, stopped, first) => {
      if (made.location) madeInChoice.choose(made.location);
      // The region is one of the country the parts are made in: a region of another country (the place was changed since) is left out.
      const placed = planAt(made, made.location, made.location ? regionOfPlan(made, await regionsOf(made.location)) : null);
      try {
        return await runIntake(placed, byName, intakeApi, onEvent, undefined, stopped, first);
      } finally {
        // The BOM a CAD file was imported into first is already beside the chat: its parts, its rows and its total are read again now
        // they have their costs.
        if (first) {
          void queryClient.invalidateQueries({ queryKey: ['bom-items'] });
          void queryClient.invalidateQueries({ queryKey: ['bom'] });
        }
        void queryClient.invalidateQueries({ queryKey: ['projects'] });
        void queryClient.invalidateQueries({ queryKey: ['cost-analytics'] });
      }
    },
  });
  const answer = (id: number, given: Answer) => answerQuestion(id, given, buildDeps());
  const approve = (id: number, chosen: (string | null)[]) => approveProcesses(id, chosen, buildDeps());
  /** What the chat beside a made part calls. A change it makes is read again by everything that shows the part. */
  const agentDeps = (): AgentDeps => ({
    turn: costStudioTurnsApi.turn,
    restore: costStudioTurnsApi.restore,
    changed: itemId => {
      for (const key of [['bom-items', 'detail', itemId], ['bom-items', itemId], ['projects'], ['cost-analytics']]) void queryClient.invalidateQueries({ queryKey: key });
    },
    show: (itemId, shown) => { setShownIn(shown.faces.length > 0 ? { itemId, shown, at: Date.now() } : null); },
    view: showView,
  });
  /** What is lit up in the shown part's 3D model: it is what is selected, and the next message is about it. */
  const selected = part && shownIn?.itemId === part.itemId ? shownIn.shown : null;
  const about = aboutPart ? aboutWords(selected) : '';
  /** A message about the part. The panel beside the chat goes back to the part's cost, which is what a change is seen in: a view is shown there only when this message asks for one. */
  const toAgent = (said: string) => { if (!part) return; setOpenView(null); void sendToAgent(said, part, agentDeps(), selected); };
  const undo = (id: number, force: boolean): Promise<UndoRefusal> => undoChange(id, agentDeps(), force);

  /**
   * Edit, pressed on a sent message: the message is in the prompt box, with the files it had, to be changed and sent again, and the
   * box is set to send it the way it was first sent. Where a project was already made from the message it is left as it is, and the
   * box says so (edit.ts). Cancel puts the box back; nothing else had changed.
   */
  const edit = (entry: UserEntry) => {
    const back = takeBack(entry, mode);
    if (!back) return;
    dictation.cancel();                               // what is still being heard must not be added to the message
    setRefused([]);
    setTypedWhy(null);
    setTaken({ back, mode });
    if (back.via !== 'agent' && back.via !== mode) modeChoice.choose(back.via);
  };
  const cancelEdit = () => {
    if (taken && putBack(taken.back) && taken.mode !== mode) modeChoice.choose(taken.mode);
    setTaken(null);
  };
  // The message is in the box to be changed: the cursor goes there, after its last word.
  useEffect(() => {
    const field = textarea.current;
    if (!taken || !field) return;
    field.focus();
    field.setSelectionRange(field.value.length, field.value.length);
  }, [taken]);

  /** What the send button does: in Ask, ask; else answer the open question, or start the conversation (Build creates at its end, Plan shows the plan). */
  const send = () => {
    dictation.cancel();                               // the box is emptied now: what is still being heard must not fill it again
    setRefused([]);
    setTypedWhy(null);
    // A message that was being edited: the conversation goes back to before it now, and the box sends into that, as shown. It is never
    // sent below the old conversation: where it can no longer be edited, nothing is sent and the box says why.
    if (taken) {
      setTaken(null);
      if (!editing || !cutBack(editing)) { setTypedWhy('That message can no longer be edited, so nothing was sent. Send it again to add it as a new message.'); return; }
    }
    if (toPlanner && !editing) {
      void tellPlan(note, buildDeps());
    } else if (aboutPart) {
      toAgent(note);
    } else if (mode === 'ask') {
      void askQuestion(note.trim(), files, (question, attached, chosen) => drawingReadingsApi.ask(question, attached, chosen), buildDeps().title, picked);
      setPicked([]);
    } else if (open) {
      void answer(open.id, { action: 'accept', value: note }).then(why => { if (why) setTypedWhy(why); else setNote(''); });
    } else {
      void startBuild(note, files, buildDeps(), mode, picked);
      setPicked([]);
    }
  };
  const canSend = idle && (toPlanner || aboutPart || mode === 'ask' ? note.trim() !== ''
    : open ? note.trim() !== '' && files.length === 0   // a question is open: the box answers it, and nothing else starts
      : !reviewing && files.length > 0);
  const sendTitle = plan ? 'Check the plan above first' : !idle ? INTAKE_SEND[mode] : toPlanner ? (canSend ? (open ? 'Answer the question' : 'Send') : open ? 'Answer the question' : 'Type what to change first')
    : aboutPart ? (canSend ? 'Send' : 'Type a message first')
    : mode === 'ask' ? (canSend ? 'Ask' : 'Type a question first') : open ? 'Answer the question' : reviewing ? 'Approve the processes above first' : canSend ? INTAKE_SEND[mode] : 'Add a file first';

  /** A new chat: the page goes back to its start, and the chat that was open stays in the list to go back to. */
  const reset = () => { intakeChats.startNew(); setRefused([]); setTypedWhy(null); setTaken(null); };
  /** A correction to the plan being checked. It is the conversation's own plan, so what is created is what is shown. */
  const setPlan = (change: (current: IntakePlan) => IntakePlan) => {
    const now = intakeDraft.get().build;
    if (now?.review === 'ready') intakeDraft.setBuild({ ...now, plan: change(now.plan) });
  };
  const setPart = (file: string, change: Partial<PlanPart>) => { setPlan(current => ({ ...current, parts: current.parts.map(p => (p.file === file ? { ...p, ...change } : p)) })); };
  const blockers = plan ? planBlockers(plan) : [];

  /** A conversation is open: the page is the conversation, with the prompt at its foot. Else it is the start, with the prompt in its middle. */
  const chat = thread.length > 0;
  const prompt = (
    <div className={`relative rounded-3xl border bg-card shadow-lg transition-colors ${dragging ? 'border-primary ring-2 ring-primary/30' : 'border-border'}`}>
      <WorkPicker open={picking} onClose={() => { setPicking(false); }} already={picked} onAdd={more => { setPicked(was => [...was, ...more]); }} />
      {/* What was picked from the organization's own work: sent with the next message, to compare with. */}
      {picked.length > 0 && (
        <ul className="flex flex-wrap gap-1.5 px-4 pt-3" aria-label="Compare with">
          {picked.map(pick => (
            <li key={pick.id} className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-border bg-muted px-2.5 py-1 text-xs text-foreground">
              {pick.id.startsWith('bom:') ? <Layers className="h-3.5 w-3.5 shrink-0 text-muted-foreground" /> : <Box className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />}
              <span className="min-w-0 break-words">{pick.name}</span>
              <button type="button" aria-label={`Remove ${pick.name}`} disabled={!idle} onClick={() => { setPicked(was => was.filter(other => other.id !== pick.id)); }} className="rounded-full p-0.5 text-muted-foreground hover:bg-background hover:text-foreground">
                <X className="h-3 w-3" />
              </button>
            </li>
          ))}
        </ul>
      )}
      {/* A file added or sent, opened to look at: drawn over the page (a dialog), so it is mounted here, in every state of the page. */}
      <FilePreview file={previewing} onClose={() => { setPreviewing(null); }} />
      {dragging && (
        <div className="pointer-events-none absolute inset-0 z-10 flex flex-col items-center justify-center gap-0.5 rounded-3xl border-2 border-dashed border-primary bg-card/95 text-center">
          <Upload className="h-5 w-5 text-primary" />
          <p className="text-sm font-semibold text-foreground">Drop to add</p>
          <p className="text-xs text-muted-foreground">Drawings, pictures, STEP or Parasolid files, or a zip</p>
        </div>
      )}
      {about !== '' && (
        <div className="px-4 pt-3">
          <span className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-border bg-muted px-2.5 py-1 text-xs text-foreground" role="status" aria-label={`About: ${about}`}>
            <Crosshair className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            <span className="min-w-0 break-words">About: {about}</span>
            <button type="button" aria-label="Clear the selection" title="Clear the selection" className="rounded-full p-0.5 text-muted-foreground hover:bg-foreground/10 hover:text-foreground" onClick={() => { setShownIn(null); }}>
              <X className="h-3 w-3" />
            </button>
          </span>
        </div>
      )}
      {editing && (
        <div className="flex items-center justify-between gap-2 px-4 pt-3">
          <span className="inline-flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground" role="status">
            <Pencil className="h-3.5 w-3.5 shrink-0" />
            <span className="min-w-0 break-words">
              Editing your message. The chat went back to before it: change it and send.
              {editing.left && ' What was already made from it stays in Projects, and sending makes a new project.'}
            </span>
          </span>
          <Button type="button" variant="ghost" size="sm" className="h-7 shrink-0 px-2 text-xs" title="Put the chat back as it was" onClick={cancelEdit}>Cancel</Button>
        </div>
      )}
      <Textarea
        ref={textarea} value={note} disabled={!idle} onChange={event => { setNote(event.target.value); }}
        onKeyDown={event => {
          if (event.key === 'Enter' && !event.shiftKey && canSend) { event.preventDefault(); send(); }
          if (event.key === 'Escape' && editing) { event.preventDefault(); cancelEdit(); }
        }}
        placeholder={stillPlaceholder}
        aria-label={INTAKE_BOX[mode]}
        className="min-h-[56px] resize-none border-none bg-transparent px-5 pb-2 pt-4 text-base shadow-none focus-visible:ring-0 focus-visible:ring-offset-0"
      />
      {files.length > 0 && (
        <ul className="flex flex-wrap items-end gap-2 px-4 pb-1" aria-label="Files added">
          {files.map(file => {
            const remove = idle ? () => { setFiles(current => current.filter(f => f.name !== file.name)); } : null;
            // A picture is shown as the picture; a PDF or a CAD file, which the page cannot draw, by its name.
            return isPicture(file.name) ? <PictureTile key={file.name} file={file} onRemove={remove} onOpen={() => { setPreviewing(file); }} /> : <FileTile key={file.name} file={file} onRemove={remove} onOpen={() => { setPreviewing(file); }} />;
          })}
        </ul>
      )}
      <div className="flex items-center justify-between gap-2 p-3">
        <input ref={picker} type="file" multiple accept={INTAKE_ACCEPT} className="hidden"
          onChange={event => { if (event.target.files) add(event.target.files); event.target.value = ''; }} />
        <div className="flex shrink-0 items-center gap-1">
          {/* Add: files from this computer, or BOMs and parts from the organization's own work to compare with (WorkPicker). */}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button" variant="ghost" size="icon" aria-label="Add" title="Add files, or BOMs and parts from your work" disabled={!idle} className="h-9 w-9 rounded-full text-muted-foreground">
                <Plus className="h-5 w-5" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-64">
              <DropdownMenuItem onSelect={() => { picker.current?.click(); }} className="items-start gap-2">
                <Upload className="mt-0.5 h-4 w-4" />
                <span><span className="block font-medium">Attach files</span><span className="block text-xs text-muted-foreground">Drawings, pictures, STEP or Parasolid files, or a zip</span></span>
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => { setPicking(true); }} className="items-start gap-2">
                <Search className="mt-0.5 h-4 w-4" />
                <span><span className="block font-medium">Add from your work</span><span className="block text-xs text-muted-foreground">BOMs and parts to compare with, or to make the same way</span></span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button" variant="ghost" size="sm" disabled={!idle}
                aria-label={`Mode: ${intakeModeOf(mode).label}`} title="What the prompt does with this"
                className="h-9 shrink-0 gap-1 rounded-full px-3 text-sm font-medium text-foreground">
                {intakeModeOf(mode).label}
                <ChevronDown className="h-4 w-4 text-muted-foreground" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-72">
              <DropdownMenuRadioGroup value={mode} onValueChange={modeChoice.choose}>
                {INTAKE_MODES.map(m => (
                  <DropdownMenuRadioItem key={m.key} value={m.key} className="items-start">
                    <span>
                      <span className="block font-medium">{m.label}</span>
                      <span className="block text-xs text-muted-foreground">{m.hint}</span>
                    </span>
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {dictation.available && (
            <Button type="button" variant={dictation.listening ? 'default' : 'ghost'} size="icon" aria-pressed={dictation.listening} disabled={!idle}
              aria-label={dictation.listening ? 'Stop dictating' : 'Dictate'}
              title={dictation.listening ? 'Listening. Press to stop.' : "Dictate what the job is (the browser's speech recognition)"}
              className={`h-9 w-9 shrink-0 rounded-full ${dictation.listening ? 'animate-pulse' : 'text-muted-foreground'}`}
              onClick={() => { if (dictation.listening) dictation.stop(); else { saidBefore.current = note; dictation.start(); } }}>
              <Mic className="h-4 w-4" />
            </Button>
          )}
          {working ? (
            // The conversation is busy: the send button is Stop. While parts are being created it ends after the step in hand.
            <Button type="button" size="icon" aria-label="Stop" title={stopping ? 'Stopping after the step in hand' : 'Stop'} disabled={stopping} onClick={() => { if (!stopAgent() && !stopPlanner()) stopBuild(); }} className="h-9 w-9 rounded-full">
              {stopping ? <Loader2 className="h-4 w-4 animate-spin" /> : <Square className="h-3.5 w-3.5 fill-current" />}
            </Button>
          ) : (
            <Button type="button" size="icon" aria-label={toPlanner ? (open ? 'Answer' : 'Send') : open && mode !== 'ask' ? 'Answer' : INTAKE_SEND[mode]} title={sendTitle}
              disabled={!canSend} onClick={send} className="h-9 w-9 rounded-full">
              <ArrowUp className="h-4 w-4" />
            </Button>
          )}
        </div>
      </div>
    </div>
  );
  const notices = (
    <>
      {/* Each kind of file that was not taken, with what it is and what to add instead: a native CAD file is sent to a STEP export. */}
      {refusedFiles(refused).map(line => <p key={line} className="break-words text-center text-xs text-destructive" role="alert">{line}</p>)}
      {dictation.problem && <p className="text-center text-xs text-destructive" role="alert">{dictation.problem}</p>}
      {typedWhy && <p className="text-center text-xs text-destructive" role="alert">{typedWhy}</p>}
    </>
  );
  /** Plan mode's plan, under the conversation that led to it: every field can be corrected, and one click creates it. */
  const planCard = plan && (
    <Card className="rounded-2xl shadow-sm">
      <CardHeader className="border-b border-border p-5 pb-4">
        <CardTitle className="text-lg font-semibold">Check the plan</CardTitle>
        <p className="text-sm text-muted-foreground">This is what was read and what you answered. Correct anything that is wrong; nothing is created until you click Create project.</p>
      </CardHeader>
      <CardContent className="space-y-5 p-5">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Project"><Input value={plan.projectName} onChange={event => { setPlan(current => ({ ...current, projectName: event.target.value })); }} /></Field>
          <Field label="BOM"><Input value={plan.bomName} onChange={event => { setPlan(current => ({ ...current, bomName: event.target.value })); }} /></Field>
        </div>
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          <Field label="Made in">
            <select aria-label="Made in" className={SELECT} value={plan.location} onChange={event => { setPlan(current => planAt(current, event.target.value, null)); }}>
              <option value="">Choose a location</option>
              {(factories ?? []).map(f => <option key={f.location} value={f.location}>{f.location} ({f.code})</option>)}
            </select>
          </Field>
          {planRegions.length > 0 && (
            <Field label="Region">
              <select aria-label="Region" className={SELECT} value={regionOfPlan(plan, planRegions)?.region ?? ''}
                onChange={event => { setPlan(current => planAt(current, current.location, planRegions.find(r => r.region === event.target.value) ?? null)); }}>
                {planRegions.map(r => <option key={r.region} value={r.region}>{r.name}</option>)}
              </select>
            </Field>
          )}
          <Field label="Annual volume"><Input inputMode="numeric" placeholder="Not stated" defaultValue={plan.annualVolume ?? ''} onChange={event => { setPlan(current => ({ ...current, annualVolume: wholeNumber(event.target.value) })); }} /></Field>
          <Field label="Production life (years)"><Input inputMode="decimal" placeholder="Engine's own" defaultValue={plan.productionLifeYears ?? ''} onChange={event => { setPlan(current => ({ ...current, productionLifeYears: yearsOf(event.target.value) })); }} /></Field>
          <Field label="Batch size"><Input inputMode="numeric" placeholder="Engine's own" defaultValue={plan.batchSize ?? ''} onChange={event => { setPlan(current => ({ ...current, batchSize: wholeNumber(event.target.value) })); }} /></Field>
        </div>

        {plan.parts.length > 0 && (
          <ul className="divide-y divide-border rounded-lg border border-border">
            {plan.parts.map(part => <PartRow key={part.file} part={part} groups={groups} onChange={change => { setPart(part.file, change); }} />)}
          </ul>
        )}
        {plan.cadFiles.length > 0 && (
          <p className="text-sm text-muted-foreground"><span className="font-medium text-foreground">Imported as they are:</span> {plan.cadFiles.join(', ')}. Their parts appear in the BOM when the import finishes.</p>
        )}
        <div className="flex flex-wrap items-center gap-3 border-t border-border pt-4">
          <Button onClick={() => { void createPlanned(buildDeps()); }} disabled={blockers.length > 0}>Create project</Button>
          <Button variant="outline" onClick={reset}>Start over</Button>
          {blockers.length > 0 && <p className="text-sm text-muted-foreground" role="status">{blockers[0]}</p>}
        </div>
      </CardContent>
    </Card>
  );

  if (chat) {
    // Like a chat page: what was said runs down the middle of the page and scrolls by itself; the prompt stays at the foot.
    const conversation = (
      <section aria-label="Chat" className="flex h-full flex-col">
        <div className="mx-auto flex w-full max-w-3xl shrink-0 items-center justify-between gap-3 px-4 pt-4">
          <div className="flex min-w-0 items-center gap-1">
            {renaming && listed ? <ChatTitleEdit chat={listed} className="w-64 max-w-full" onDone={() => { setRenaming(false); }} /> : (
              <h1 className="min-w-0 break-words text-base font-semibold text-foreground" title={listed?.title ?? chatTitle(thread)}>{listed?.title ?? chatTitle(thread)}</h1>
            )}
            {listed && !renaming && (
              <ChatMenu chat={listed} busy={working} onRename={() => { setRenaming(true); }}>
                <Button type="button" variant="ghost" size="icon" className="h-8 w-8 shrink-0 rounded-full text-muted-foreground" aria-label="More for this chat" title="More"><MoreHorizontal className="h-4 w-4" /></Button>
              </ChatMenu>
            )}
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-3xl space-y-6 px-4 pb-6 pt-8 sm:pt-10">
            <Conversation thread={shown} busy={working || editing !== null} planWaits={plan !== null} onAnswer={answer} onApprove={approve} onUndo={undo} onChoose={toAgent} onEdit={edit}
              openView={openView?.id ?? null} onOpenView={entry => { showView(entry.itemId, entry.id); if (parts.some(p => p.itemId === entry.itemId)) setChosenPart(entry.itemId); }}
              shown={shownIn} onShow={(itemId, lit) => {
                // An entry of a card, pressed: the 3D model beside the chat lights up that entry alone (and turns to its part, when the chat made several).
                setShownIn(lit ? { itemId, shown: lit, at: Date.now() } : null);
                if (lit && parts.some(p => p.itemId === itemId)) setChosenPart(itemId);
              }}
              onOpenFile={setPreviewing}
              imported={cardBom ? {
                ...cardBom, working,
                // A part of the BOM beside the chat opens there; a part made from a drawing is shown beside the chat as the part it is.
                onOpen: itemId => { if (importedBom) setFromBom(itemId); else setChosenPart(itemId); setPreviewAsked(Date.now()); },
              } : null}
              written={{ ready: writtenReady && !working, blocker: build && writtenReady ? planBlockers(build.plan)[0] ?? null : null, onCreate: () => { void createPlanned(buildDeps()); }, onStartOver: reset }} />
            {planCard}
            <div ref={foot} />
          </div>
        </div>
        <div className="mx-auto w-full max-w-3xl shrink-0 space-y-2 px-4 pb-4">
          {prompt}
          {notices}
          {thread.at(-1)?.kind !== 'result' && (
            <div className="flex justify-end px-2 text-xs text-muted-foreground">
              <button type="button" className="font-medium hover:text-foreground disabled:opacity-50" disabled={working} onClick={reset}>Start over</button>
            </div>
          )}
        </div>
      </section>
    );
    // Once a part is made, its Manufacturing Intelligence is beside the conversation, and the full page is one click away in a new tab.
    if (importedBom) {
      const chosen = fromBom ? { itemId: fromBom, projectId: importedBom.projectId, bomId: importedBom.bomId, file: '', costed: true, detail: '' } : null;
      return (
        <CostWorkspace chat={conversation} previewAt={previewAsked}
          preview={chosen ? (
            <MiniMI key={chosen.itemId} part={chosen} shown={shownIn?.itemId === chosen.itemId ? shownIn.shown : null}
              onShown={lit => { setShownIn(was => (lit ? { itemId: chosen.itemId, shown: lit, at: was?.itemId === chosen.itemId ? was.at : 0 } : null)); }}
              others={<Button type="button" variant="outline" size="sm" className="h-8 rounded-full" onClick={() => { setFromBom(null); }}>Back to the BOM</Button>} />
          ) : <BomPanel projectId={importedBom.projectId} bomId={importedBom.bomId} onChoose={setFromBom} />} />
      );
    }
    return beside
      ? (
        <CostWorkspace chat={conversation} previewAt={Math.max(shownIn?.itemId === beside.itemId ? shownIn.at : 0, openView?.itemId === beside.itemId ? openView.at : 0, previewAsked)}
          preview={(
            <MiniMI key={beside.itemId} part={beside} shown={shownIn?.itemId === beside.itemId ? shownIn.shown : null}
              views={viewsOf(thread, beside.itemId)} openView={openView?.itemId === beside.itemId ? openView.id : null} onOpenView={id => { showView(beside.itemId, id); }}
              onShown={lit => { setShownIn(was => (lit ? { itemId: beside.itemId, shown: lit, at: was?.itemId === beside.itemId ? was.at : 0 } : null)); }}
              parts={part ? parts : madeSoFar} onChoose={setChosenPart}
              {...(parts.length > 1 ? { others: <PartSwitcher parts={parts} shown={beside.itemId} onChoose={setChosenPart} /> } : {})} />
          )} />
      )
      : conversation;
  }
  return (
    <section aria-label="Start from a drawing" className="space-y-6">
      <div className="mx-auto w-full max-w-3xl space-y-4">
        <div className="text-center">
          <h1 className="text-balance text-3xl font-semibold tracking-tight text-foreground sm:text-4xl lg:text-5xl">{title}</h1>
          <p className="mt-2 text-sm text-muted-foreground">Drop a drawing, a picture of a part, STEP or Parasolid files, or a zip. The project, the BOM and the parts are made for you.</p>
        </div>
        {prompt}
        <div className="flex flex-wrap items-center justify-center gap-2">
          <Button type="button" variant="outline" size="sm" className="gap-1.5 rounded-full" onClick={() => picker.current?.click()}><ImageIcon className="h-4 w-4" /> Drawing or picture</Button>
          <Button type="button" variant="outline" size="sm" className="gap-1.5 rounded-full" onClick={() => picker.current?.click()}><Upload className="h-4 w-4" /> STEP files or a zip</Button>
        </div>
        {notices}
      </div>
    </section>
  );
}

/**
 * The conversation: what the person sent, what the build did and said, its questions, and what it made. It is written straight on
 * the page, not in a box: the person's words in a tinted bubble on the right, the rest down the left; the newest is at the foot.
 */
/**
 * A message the person sent: its files, its words, and what it was about, with a pencil to its right. Where the message may be
 * edited (edit.ts) the pencil takes it back into the prompt box. Where it may not, a paler pencil says why when pressed: a change
 * to the part is undone first. While the conversation is busy no pencil shows.
 */
function UserMessage({ entry, why, busy, onEdit, onOpenFile }: {
  entry: UserEntry; /** Why it cannot be edited (edit.ts), or null when it can. */ why: string | null; busy: boolean; onEdit: () => void; onOpenFile: (file: File) => void;
}) {
  const canEdit = why === null;
  const [told, setTold] = useState(false);                          // the reason it cannot be edited was asked for
  return (
    <div className="group flex items-end justify-end gap-1">
      <div className="flex min-w-0 flex-1 flex-col items-end gap-2">
        {entry.files.length > 0 && (
          <ul className="flex flex-wrap items-end justify-end gap-2" aria-label="Files sent">
            {entry.files.map(file => (isPicture(file.name) ? <PictureTile key={file.name} file={file} onRemove={null} onOpen={() => { onOpenFile(file); }} /> : <FileTile key={file.name} file={file} onRemove={null} onOpen={() => { onOpenFile(file); }} />))}
          </ul>
        )}
        {entry.text && <p className="max-w-[85%] whitespace-pre-wrap rounded-2xl bg-primary/10 px-4 py-2 text-sm text-foreground">{entry.text}</p>}
        {entry.picked && entry.picked.length > 0 && (
          <p className="flex max-w-[85%] flex-wrap justify-end gap-1 text-xs text-muted-foreground" aria-label="Compared with">
            <span>Compared with</span>
            {entry.picked.map(pick => <span key={pick.id} className="break-words rounded-full border border-border bg-muted px-2 py-0.5 text-foreground">{pick.name}</span>)}
          </p>
        )}
        {entry.about && <p className="max-w-[85%] break-words text-right text-xs text-muted-foreground">About: {entry.about}</p>}
        {told && !canEdit && !busy && <p role="status" className="max-w-[85%] break-words text-right text-xs text-muted-foreground">{why}</p>}
      </div>
      {/* The pencil's place is kept while it is not shown, so the message does not move when the conversation becomes busy. */}
      <div className="flex h-7 w-7 shrink-0 items-center justify-center">
        {!busy && (
          <Button type="button" variant="ghost" size="icon" title={canEdit ? 'Edit: back to the prompt box' : why}
            {...(canEdit ? { 'aria-label': 'Edit message' } : { 'aria-label': 'Why this message cannot be edited', 'aria-expanded': told })}
            className={cn('h-7 w-7 shrink-0 text-muted-foreground opacity-0 transition-opacity focus-visible:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100',
              !canEdit && 'text-muted-foreground/50 hover:bg-transparent hover:text-muted-foreground/50')}
            onClick={() => { if (canEdit) onEdit(); else setTold(shown => !shown); }}>
            <Pencil className="h-3.5 w-3.5" />
          </Button>
        )}
      </div>
    </div>
  );
}

const PLAN_FROM: Record<PlanDecisionFrom, string> = { you: 'You said', picture: 'From the picture', master_data: 'Master Data', web: 'Web', assumed: 'Assumed', your_work: 'From your work' };

/**
 * A plan the planner wrote, in the conversation: what it understood, every value the part is created from with where it comes from
 * and why, how it will be costed, what is still open, and its sources. It holds no cost: that is computed once the part is created.
 * The plan that waits has Create project; one that a correction replaced is kept above the new one, and says so.
 */
function WrittenPlanCard({ written, current, blocker, onCreate, onStartOver }: {
  written: WrittenPlan; /** The plan that waits to be created: the last one written, with nothing under way. */ current: boolean;
  blocker: string | null; onCreate: () => void; onStartOver: () => void;
}) {
  const { part } = written;
  const facts = [part.processGroup, part.materialGrade, `Made in ${part.location}`,
    `${part.annualVolume.toLocaleString('en-US')} a year`, `${part.productionLifeYears} ${part.productionLifeYears === 1 ? 'year' : 'years'}`];
  const heading = 'text-xs font-semibold uppercase tracking-wide text-muted-foreground';
  return (
    <article aria-label={`Plan: ${part.name}`} className="rounded-2xl border border-border bg-card shadow-sm">
      <header className="space-y-2 border-b border-border p-5 pb-4">
        <p className={heading}>Plan</p>
        <h2 className="text-lg font-semibold text-foreground">{part.name}</h2>
        <ul className="flex flex-wrap gap-1.5" aria-label="What the part is created from">
          {facts.map(fact => <li key={fact} className="rounded-full border border-border bg-muted px-2.5 py-0.5 text-xs text-foreground">{fact}</li>)}
        </ul>
      </header>
      <div className="space-y-5 p-5">
        <PlanDetails written={written} />
      </div>
      <PlanFooter current={current} blocker={blocker} onCreate={onCreate} onStartOver={onStartOver} />
    </article>
  );
}

const PLAN_HEADING = 'text-xs font-semibold uppercase tracking-wide text-muted-foreground';

/** What a written plan says besides its values: what was understood, what it is built on, how it is costed, what is open, its sources. */
function PlanDetails({ written }: { written: Pick<WrittenPlan, 'understood' | 'decisions' | 'costing' | 'open' | 'sources'> }) {
  const heading = PLAN_HEADING;
  return (
    <>
        <section className="space-y-1.5">
          <h3 className={heading}>What I understood</h3>
          <p className="whitespace-pre-wrap text-sm text-foreground">{written.understood}</p>
        </section>
        {written.decisions.length > 0 && (
          <section className="space-y-2">
            <h3 className={heading}>What the plan is built on</h3>
            <ul className="divide-y divide-border rounded-lg border border-border">
              {written.decisions.map(decision => (
                <li key={`${decision.what}:${decision.value}`} className="space-y-1 px-3 py-2.5 text-sm">
                  <p className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                    <span className="text-muted-foreground">{decision.what}</span>
                    <span className="font-medium text-foreground">{decision.value}</span>
                    <span className={cn('rounded-full border px-2 py-0.5 text-xs', decision.from === 'assumed' ? 'border-warning/40 bg-warning/10 text-foreground' : 'border-border bg-muted text-muted-foreground')}>{PLAN_FROM[decision.from]}</span>
                  </p>
                  {decision.why && <p className="text-muted-foreground">{decision.why}</p>}
                </li>
              ))}
            </ul>
          </section>
        )}
        <section className="space-y-1.5">
          <h3 className={heading}>How it will be costed</h3>
          <p className="whitespace-pre-wrap text-sm text-foreground">{written.costing}</p>
        </section>
        {written.open.length > 0 && (
          <section className="space-y-1.5">
            <h3 className={heading}>Still open</h3>
            <ul className="list-disc space-y-1 pl-5 text-sm text-foreground">{written.open.map(point => <li key={point}>{point}</li>)}</ul>
          </section>
        )}
        {written.sources.length > 0 && (
          <section className="space-y-1.5">
            <h3 className={heading}>Sources</h3>
            <ul className="space-y-1 text-sm">
              {written.sources.map(source => (
                <li key={source.url}>
                  <a href={source.url} target="_blank" rel="noopener noreferrer" className="inline-flex max-w-full items-baseline gap-1 break-all text-primary underline-offset-2 hover:underline">
                    <Globe className="h-3.5 w-3.5 shrink-0 self-center" />{source.title}
                  </a>
                </li>
              ))}
            </ul>
          </section>
        )}
    </>
  );
}

/** Create project and Start over under the plan that waits; a word under one that no longer does. */
function PlanFooter({ current, blocker, onCreate, onStartOver }: { current: boolean; blocker: string | null; onCreate: () => void; onStartOver: () => void }) {
  return (
    <footer className="space-y-3 border-t border-border p-5 pt-4">
        {current ? (
          <>
            <div className="flex flex-wrap items-center gap-3">
              <Button onClick={onCreate} disabled={blocker !== null}>Create project</Button>
              <Button variant="outline" onClick={onStartOver}>Start over</Button>
              {blocker && <p className="text-sm text-muted-foreground" role="status">{blocker}</p>}
            </div>
            <p className="text-sm text-muted-foreground">Nothing is created until you click Create project. The cost is computed then. To change something, type it below.</p>
          </>
        ) : <p className="text-sm text-muted-foreground">This plan is not the one that waits: see below.</p>}
    </footer>
  );
}

/**
 * The plan of a CAD file: the product, where, how many and how long, then each part as the CAD has it (name, quantity, true size)
 * with the process and material it is costed with and why, and the rest of the file's parts as the plan's fallback.
 */
function AssemblyPlanCard({ written, parts, partsTotal, current, carried, blocker, onCreate, onStartOver }: {
  written: WrittenAssemblyPlan; parts: AssemblyPartContext[]; partsTotal: number; current: boolean;
  /** Written in Build: the parts are in the BOM already and the plan is carried out at once, so nothing waits for a Create. */
  carried: boolean; blocker: string | null; onCreate: () => void; onStartOver: () => void;
}) {
  const facts = [`Made in ${written.location}`, `${written.annualVolume.toLocaleString('en-US')} a year`, `${written.productionLifeYears} ${written.productionLifeYears === 1 ? 'year' : 'years'}`,
    `${partsTotal} ${partsTotal === 1 ? 'part' : 'parts'}`];
  const others = partsTotal - parts.length;
  return (
    <article aria-label={`Plan: ${written.name}`} className="rounded-2xl border border-border bg-card shadow-sm">
      <header className="space-y-2 border-b border-border p-5 pb-4">
        <p className={PLAN_HEADING}>Plan</p>
        <h2 className="text-lg font-semibold text-foreground">{written.name}</h2>
        <ul className="flex flex-wrap gap-1.5" aria-label="What the parts are costed with">
          {facts.map(fact => <li key={fact} className="rounded-full border border-border bg-muted px-2.5 py-0.5 text-xs text-foreground">{fact}</li>)}
        </ul>
      </header>
      <div className="space-y-5 p-5">
        <section className="space-y-2">
          <h3 className={PLAN_HEADING}>How each part is made</h3>
          <ul className="divide-y divide-border rounded-lg border border-border" aria-label="Parts and how they are made">
            {parts.map(part => {
              const chosen = planForPart(written, part.key);
              return (
                <li key={part.key} className="space-y-1 px-3 py-2.5 text-sm">
                  <p className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                    <span className="font-medium text-foreground">{part.name}</span>
                    <span className="text-muted-foreground">{part.quantity} per product{part.sizeMm ? ` · ${part.sizeMm.map((side: number) => Math.round(side)).join(' × ')} mm` : ''}</span>
                  </p>
                  <p className="flex flex-wrap gap-1.5">
                    <span className="rounded-full border border-border bg-muted px-2 py-0.5 text-xs text-foreground">{chosen.processGroup}</span>
                    <span className="rounded-full border border-border bg-muted px-2 py-0.5 text-xs text-foreground">{chosen.materialGrade}</span>
                  </p>
                  {chosen.why && <p className="text-muted-foreground">{chosen.why}</p>}
                </li>
              );
            })}
            {others > 0 && (
              <li className="px-3 py-2.5 text-sm text-muted-foreground">
                The other {others} {others === 1 ? 'part is' : 'parts are'} made as {written.fallback.processGroup}, {written.fallback.materialGrade}.
              </li>
            )}
          </ul>
        </section>
        <PlanDetails written={written} />
      </div>
      {carried
        ? (
          <footer className="border-t border-border p-5 pt-4">
            <p className="text-sm text-muted-foreground">Each part is costed with these choices, and its cost shows in the BOM beside this chat. To change one, open the part there and say what to change.</p>
          </footer>
        )
        : <PlanFooter current={current} blocker={blocker} onCreate={onCreate} onStartOver={onStartOver} />}
    </article>
  );
}

function Conversation({ thread, busy, planWaits, onAnswer, onApprove, onUndo, onChoose, onEdit, onOpenFile, written, imported, openView, onOpenView, shown, onShow }: {
  thread: Entry[]; busy: boolean; /** A plan is waiting to be checked: the box is the plan's. */ planWaits: boolean;
  /** The view the panel beside the chat shows (its entry's id), and what a press on a view's card does. */
  openView: number | null; onOpenView: (entry: ViewEntry) => void;
  /** What the 3D model beside the chat lights up, and of which part; and what a press on an entry of a card in the chat does (null clears it). */
  shown: { itemId: string; shown: ShownFeatures } | null; onShow: (itemId: string, shown: ShownFeatures | null) => void;
  onAnswer: (id: number, answer: Answer) => Promise<string | null>;
  /** The OK on a review of processes, with the process chosen for each of its parts. */
  onApprove: (id: number, chosen: (string | null)[]) => Promise<string | null>;
  onUndo: (id: number, force: boolean) => Promise<UndoRefusal>; onChoose: (option: string) => void;
  onEdit: (entry: UserEntry) => void;
  /** Opens a file sent with a message to look at. */
  onOpenFile: (file: File) => void;
  /** The planner's plan: whether the last one written waits to be created, what keeps it from being created, and its two buttons. */
  written: { ready: boolean; blocker: string | null; onCreate: () => void; onStartOver: () => void };
  /** The BOM of a CAD file or of parts made from drawings: its parts are shown in the chat as boxes under the build's last step, and open beside the chat. */
  imported?: { projectId: string; bomId: string; working: boolean; onOpen: (itemId: string) => void } | null;
}) {
  /** The step of the CAD file being imported (or imported last), or of the last part made from a drawing: its parts are shown under it. */
  const lastImport = partsCardStep(thread);
  const lastPlan = thread.reduce((found, entry) => (entry.kind === 'plan' || entry.kind === 'assembly_plan' ? entry.id : found), -1);
  return (
    <div aria-label="Conversation" className="space-y-5">
      {thread.map(entry => {
        if (entry.kind === 'user') {
          return <UserMessage key={entry.id} entry={entry} why={whyNotEditable(thread, entry.id, busy, planWaits)} busy={busy} onEdit={() => { onEdit(entry); }} onOpenFile={onOpenFile} />;
        }
        if (entry.kind === 'step') {
          const line = <Line key={entry.id} state={entry.state} title={entry.title} detail={entry.detail} />;
          // Under the file's own step, its parts as they arrive: a box with each one's 3D model, then the list of them all.
          if (imported && entry.id === lastImport) {
            return (
              <div key={entry.id} className="space-y-3">
                {line}
                <ImportedPartsCard projectId={imported.projectId} bomId={imported.bomId} working={imported.working} onOpen={imported.onOpen} />
              </div>
            );
          }
          return line;
        }
        // Kept from an earlier version only (a 3D model generated from a picture): none is made or shown any more.
        if (entry.kind === 'model') return null;
        if (entry.kind === 'report') return <ReportCard key={entry.id} report={entry.report} />;
        if (entry.kind === 'processes') return <ProcessReviewCard key={entry.id} review={entry.review} from={entry.from} approved={entry.approved} passed={passedBy(thread, entry.id)} busy={busy} onApprove={chosen => onApprove(entry.id, chosen)} />;
        // What was read off a drawing is shown as its points, one to a line (the line breaks are kept), with the whole reading behind
        // "more"; anything else said, as it is.
        if (entry.kind === 'say') {
          return entry.points
            ? <DrawingPoints key={entry.id} points={entry.points} full={entry.text} />
            : <p key={entry.id} className="whitespace-pre-wrap text-sm text-foreground">{entry.text}</p>;
        }
        if (entry.kind === 'question') return <QuestionCard key={entry.id} entry={entry} onAnswer={given => onAnswer(entry.id, given)} />;
        if (entry.kind === 'plan') {
          return <WrittenPlanCard key={entry.id} written={entry.written} current={written.ready && entry.id === lastPlan} blocker={written.blocker} onCreate={written.onCreate} onStartOver={written.onStartOver} />;
        }
        if (entry.kind === 'assembly_plan') {
          return <AssemblyPlanCard key={entry.id} written={entry.written} parts={entry.parts} partsTotal={entry.partsTotal} current={written.ready && entry.id === lastPlan}
            carried={entry.carried === true} blocker={written.blocker} onCreate={written.onCreate} onStartOver={written.onStartOver} />;
        }
        // The chat beside a made part: its words as they are written, a change it made, a question it asks.
        if (entry.kind === 'agent') {
          return (
            <p key={entry.id} className="whitespace-pre-wrap text-sm text-foreground">
              {entry.text}{entry.streaming && <span aria-hidden className="ml-0.5 inline-block h-4 w-1.5 animate-pulse rounded-sm bg-foreground/50 align-text-bottom" />}
            </p>
          );
        }
        if (entry.kind === 'change') return <ChangeCard key={entry.id} entry={entry} busy={busy} onUndo={force => onUndo(entry.id, force)} />;
        if (entry.kind === 'ask') return <AskOptions key={entry.id} entry={entry} busy={busy} onChoose={onChoose} />;
        if (entry.kind === 'view') {
          // A card the chat put in the conversation is drawn here in full; a view of the panel is a card that opens it there again.
          return inChat(entry)
            ? <ChatView key={entry.id} entry={entry} shown={shown?.itemId === entry.itemId ? shown.shown : null} onShow={lit => { onShow(entry.itemId, lit); }} />
            : <ViewCard key={entry.id} entry={entry} open={openView === entry.id} onOpen={() => { onOpenView(entry); }} />;
        }
        return null;
      })}
    </div>
  );
}

/**
 * A question the conversation asks, as a card: up to five answers that fit this part, the likeliest first and marked Recommended,
 * each with why; a line for the person's own answer; Skip and Next. While the person types, the answers their words match are
 * offered. Once answered it is one line.
 */
function QuestionCard({ entry, onAnswer }: { entry: Extract<Entry, { kind: 'question' }>; onAnswer: (answer: Answer) => Promise<string | null> }) {
  const { question, answer } = entry;
  const [chosen, setChosen] = useState<string | null>(question.pick);
  const [own, setOwn] = useState('');
  const [why, setWhy] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  if (answer) {
    return (
      <p className="flex items-start gap-3 text-sm text-muted-foreground">
        <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" />
        <span><span className="font-medium text-foreground">{question.text}</span> {answer.action === 'skip' ? 'Skipped.' : answer.value}</span>
      </p>
    );
  }
  // What is typed searches the answers; words that find none leave the question's own offers in place (the build may have put there
  // the answers those words could mean).
  const words = own.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const found = words.length > 0 ? question.choices.filter(choice => words.every(word => choice.toLowerCase().includes(word))).slice(0, 5) : [];
  const offered: Option[] = found.length > 0 ? found.map(value => ({ value })) : question.options;
  const typed = chosen === null && own.trim() !== '';
  const value = chosen ?? own.trim();
  const submit = async (given: Answer) => {
    setSending(true);
    setWhy(null);
    const refused = await onAnswer(given);
    setSending(false);
    if (refused) setWhy(refused);
  };
  const ROW = 'flex items-start gap-3 rounded-xl border px-3 py-2.5 text-sm transition-colors';
  const MARK = 'mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-md border text-xs font-medium tabular-nums';
  return (
    <form aria-label={question.text} className="rounded-2xl border border-border bg-card shadow-sm" onSubmit={event => { event.preventDefault(); if (value !== '') void submit({ action: 'accept', value }); }}>
      <div className="px-4 pt-4">
        <p className="font-medium text-foreground">{question.text}</p>
        <p className="mt-0.5 text-sm text-muted-foreground">{question.hint}</p>
      </div>
      <div className="space-y-1 p-2 pt-3">
        {offered.map((option, i) => {
          const on = chosen === option.value;
          // `relative`: the hidden radio is placed in its own row. Placed by the page's wrapper instead, it sat below the chat's scroll
          // area, and focusing it on a click scrolled the whole page past the conversation (a blank screen).
          return (
            <label key={option.value} className={`${ROW} relative cursor-pointer has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring ${on ? 'border-primary bg-primary/5' : 'border-transparent hover:bg-muted/60'}`}>
              <input type="radio" name={`question-${entry.id}`} className="sr-only" checked={on} onChange={() => { setChosen(option.value); }} />
              <span aria-hidden className={`${MARK} ${on ? 'border-primary bg-primary text-primary-foreground' : 'border-border text-muted-foreground'}`}>{i + 1}</span>
              <span className="min-w-0">
                <span className="font-medium text-foreground">{option.value}</span>
                {question.pick === option.value && <span className="ml-2 text-xs font-medium text-primary">Recommended</span>}
                {option.why && <span className="block text-muted-foreground">{option.why}</span>}
              </span>
            </label>
          );
        })}
        <div className={`${ROW} items-center py-1.5 focus-within:border-primary ${typed ? 'border-primary bg-primary/5' : 'border-transparent'}`}>
          <span aria-hidden className={`${MARK} mt-0 ${typed ? 'border-primary bg-primary text-primary-foreground' : 'border-border text-muted-foreground'}`}><Pencil className="h-3 w-3" /></span>
          <Input value={own} aria-label="Your own answer" placeholder={question.choices.length > 0 ? 'Something else: type to search, or write your own' : question.options.length > 0 ? 'Something else: type your own' : 'Type your answer'}
            className="h-8 border-none bg-transparent px-0 shadow-none focus-visible:ring-0 focus-visible:ring-offset-0"
            onChange={event => { setOwn(event.target.value); setChosen(null); }} />
        </div>
        {why && <p className="px-3 text-sm text-destructive" role="alert">{why}</p>}
      </div>
      <div className="flex items-center justify-between gap-3 border-t border-border px-4 py-3">
        <p className="text-xs text-muted-foreground">{question.skip}</p>
        <div className="flex shrink-0 items-center gap-2">
          <Button type="button" variant="ghost" size="sm" disabled={sending} onClick={() => { void submit({ action: 'skip' }); }}>Skip</Button>
          <Button type="submit" size="sm" disabled={sending || value === ''}>Next</Button>
        </div>
      </div>
    </form>
  );
}

/**
 * An added file the page cannot draw (a zip of CAD files, a STEP model, a PDF drawing), as a tile the size of a picture's: its
 * kind's icon, its whole name, and under it what it is and how large. A name alone in a small pill was easy to miss.
 */
function FileTile({ file, onRemove, onOpen }: { file: File; onRemove: (() => void) | null; /** Opens the file to look at (FilePreview). */ onOpen: () => void }) {
  const cad = intakeFileKind(file.name) === 'cad';
  const facts = fileFacts(file.name, file.size);
  return (
    <li className="flex h-20 min-w-56 max-w-full items-center gap-3 rounded-xl border border-border bg-card py-2 pl-3 pr-2 shadow-sm sm:max-w-sm" title={file.name}>
      <button type="button" onClick={onOpen} title={`Open ${file.name}`} className="flex min-w-0 flex-1 items-center gap-3 rounded-lg text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
        <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
          {cad ? <Box className="h-6 w-6" aria-hidden /> : <FileText className="h-6 w-6" aria-hidden />}
        </span>
        <span className="min-w-0 flex-1">
          <span className="line-clamp-2 break-all text-sm font-semibold leading-snug text-foreground">{file.name}</span>
          {facts && <span className="mt-0.5 block text-xs text-muted-foreground">{facts}</span>}
        </span>
      </button>
      {onRemove && (
        <button type="button" aria-label={`Remove ${file.name}`} onClick={onRemove}
          className="shrink-0 self-start rounded-full border border-border bg-background p-1 text-muted-foreground hover:bg-accent hover:text-foreground">
          <X className="h-3.5 w-3.5" />
        </button>
      )}
    </li>
  );
}

/** An added picture, shown as the picture itself in a small box, with its name for a screen reader and on hover. */
function PictureTile({ file, onRemove, onOpen }: { file: File; onRemove: (() => void) | null; /** Opens the picture to look at (FilePreview). */ onOpen: () => void }) {
  // The browser's own address for the file's bytes, made when the tile appears and given back when it goes.
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    const made = URL.createObjectURL(file);
    setUrl(made);
    return () => { URL.revokeObjectURL(made); };
  }, [file]);
  return (
    <li className="relative h-20 w-20 shrink-0 overflow-hidden rounded-xl border border-border bg-muted" title={file.name}>
      <button type="button" onClick={onOpen} title={`Open ${file.name}`} className="block h-full w-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
        {/* eslint-disable-next-line @next/next/no-img-element -- a file held in the browser, not one Next can optimise */}
        {url ? <img src={url} alt={file.name} className="h-full w-full object-cover" /> : <ImageIcon className="m-auto h-full w-5 text-muted-foreground" aria-label={file.name} />}
      </button>
      {onRemove && (
        <button type="button" aria-label={`Remove ${file.name}`} onClick={onRemove}
          className="absolute right-1 top-1 rounded-full border border-border bg-background/90 p-0.5 text-foreground shadow-sm hover:bg-background">
          <X className="h-3 w-3" />
        </button>
      )}
    </li>
  );
}

/**
 * Files pasted anywhere on the page are the prompt's while it is taking files: a copied picture, or a file copied in a file manager. A
 * paste that is text (also text that comes with a picture of itself, as a copied table cell does) is left to the field it is pasted into.
 */
function usePastedFiles(taking: boolean, onFiles: (files: File[]) => void) {
  useEffect(() => {
    if (!taking) return;
    const paste = (event: ClipboardEvent) => {
      const files = Array.from(event.clipboardData?.files ?? []);
      if (!pasteIsOfFiles(files.map(file => file.name), event.clipboardData?.getData('text/plain') ?? '')) return;
      event.preventDefault();
      onFiles(files);
    };
    window.addEventListener('paste', paste);
    return () => { window.removeEventListener('paste', paste); };
  }, [taking, onFiles]);
}

/**
 * Files dragged anywhere over the page are the prompt's: true while a drag that carries files is over the window, and the dropped files
 * are handed to `onFiles`. A drop of files is never left to the browser, which would open the file and lose the page; while the prompt
 * is not taking files (they are being read, the plan is open) the drop is refused. A drag that carries no files (text, a link) is left
 * alone.
 */
function useFileDrop(taking: boolean, onFiles: (files: File[]) => void): boolean {
  const [over, setOver] = useState(false);
  useEffect(() => {
    // dragenter and dragleave fire for every element the pointer crosses: only leaving the last one ends the drag.
    let depth = 0;
    const withFiles = (event: DragEvent) => carriesFiles(event.dataTransfer?.types);
    const enter = (event: DragEvent) => { if (!withFiles(event)) return; depth += 1; setOver(true); };
    const move = (event: DragEvent) => {
      if (!withFiles(event)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = taking ? 'copy' : 'none';
    };
    const leave = (event: DragEvent) => { if (!withFiles(event)) return; depth = Math.max(0, depth - 1); if (depth === 0) setOver(false); };
    const drop = (event: DragEvent) => {
      if (!withFiles(event)) return;
      event.preventDefault();
      depth = 0;
      setOver(false);
      if (taking && event.dataTransfer) onFiles(Array.from(event.dataTransfer.files));
    };
    window.addEventListener('dragenter', enter);
    window.addEventListener('dragover', move);
    window.addEventListener('dragleave', leave);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('dragenter', enter);
      window.removeEventListener('dragover', move);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('drop', drop);
    };
  }, [taking, onFiles]);
  return over && taking;
}

/**
 * Types the prompt's examples into its placeholder, one after another, while the prompt is empty and waiting (`typing`). The field is
 * written to directly, so nothing re-renders on a tick. Nothing moves for a reader who asked for less motion, or while the page is
 * hidden; when the typing stops the placeholder is `still` again (the first example, or the Ask mode's own line).
 */
function useTypedPlaceholder(field: RefObject<HTMLTextAreaElement | null>, typing: boolean, still: string) {
  useEffect(() => {
    const node = field.current;
    if (!node) return;
    // Written here as well as by React: the typing below writes to the field directly, and what it leaves must be this mode's text.
    node.placeholder = still;
    if (!typing || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    let tick = FIRST_HELD_TICK;
    const timer = window.setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      tick += 1;
      node.placeholder = placeholderAt(tick);
    }, TYPING.tickMs);
    return () => { window.clearInterval(timer); node.placeholder = still; };
  }, [field, typing, still]);
}

function Field({ label, className, children }: { label: string; className?: string; children: React.ReactNode }) {
  return <label className={`block space-y-1.5 text-sm ${className ?? ''}`}><span className="font-medium text-foreground">{label}</span>{children}</label>;
}

function Line({ state, title, detail }: { state: 'running' | 'done' | 'failed'; title: string; detail: string }) {
  return (
    <div className="flex items-start gap-3 text-sm">
      {state === 'running' ? <Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin text-muted-foreground" />
        : state === 'done' ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" />
          : <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />}
      <p className="min-w-0"><span className="break-words font-medium text-foreground">{title}</span><span className="block text-muted-foreground">{detail}</span></p>
    </div>
  );
}


/**
 * What was read off a drawing, in the chat: its two or three points, and behind "more" the whole reading (every tolerance it states
 * and every point that was not clear), so the count of points to check is never all a person can see of them.
 */
function DrawingPoints({ points, full }: { points: string; full: string }) {
  const [open, setOpen] = useState(false);
  return (
    <p className="whitespace-pre-wrap text-sm text-foreground">
      {open ? full : points}
      <button type="button" className="ml-1 underline underline-offset-2 opacity-70 hover:opacity-100" onClick={() => { setOpen(!open); }}>
        {open ? 'less' : 'more'}
      </button>
    </p>
  );
}
/** One part of the plan: what was read, and the two choices a cost needs (the process and the material grade). */
function PartRow({ part, groups, onChange }: { part: PlanPart; groups: string[]; onChange: (change: Partial<PlanPart>) => void }) {
  const { data: materials, isLoading } = useRawMaterials(
    materialPickerQuery({ processGroup: part.processGroup, group: PROCESS_MATERIALS }), { enabled: !!part.processGroup });
  const grades = useMemo(() => [...new Set((materials?.items ?? []).map(m => m.material))].sort((a, b) => a.localeCompare(b)), [materials]);
  // The grade the database names for the drawing's material, once the grades of the chosen process are in: offered, not imposed.
  // Only a grade the database decides by itself is filled in; anything less is left for the person to choose.
  const matched = useRef<string | null>(null);
  useEffect(() => {
    const processGroup = part.processGroup;
    if (!processGroup || grades.length === 0 || matched.current === processGroup) return;
    matched.current = processGroup;
    if (part.grade && grades.includes(part.grade)) return;
    if (!part.materialRead) { onChange({ grade: null }); return; }
    void statedMaterialMatch(part.materialRead, processGroup)
      .then(match => { if (matched.current === processGroup) onChange({ grade: match.material && grades.includes(match.material) ? match.material : null }); })
      .catch(() => { if (matched.current === processGroup) onChange({ grade: null }); });
  }, [grades, part.processGroup, part.grade, part.materialRead, onChange]);
  const cost = costable(part);
  // The chat shows a drawing's reading as its two or three points: every tolerance it states and every unclear point are here in full.
  const tolerances = tolerancesSummary(part);

  return (
    <li className="space-y-3 p-4">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Part name"><Input value={part.name} onChange={event => { onChange({ name: event.target.value }); }} /></Field>
        <Field label="Part number"><Input value={part.partNumber} onChange={event => { onChange({ partNumber: event.target.value }); }} /></Field>
        <Field label="Process">
          <select aria-label="Process" className={SELECT} value={part.processGroup ?? ''} onChange={event => { onChange({ processGroup: event.target.value || null, grade: null }); }}>
            <option value="">Choose the process</option>
            {groups.map(g => <option key={g} value={g}>{g}</option>)}
          </select>
        </Field>
        <Field label="Material grade">
          <select aria-label="Material grade" className={SELECT} value={part.grade ?? ''} disabled={!part.processGroup || isLoading} onChange={event => { onChange({ grade: event.target.value || null }); }}>
            <option value="">{!part.processGroup ? 'Choose the process first' : isLoading ? 'Loading grades' : 'Choose the grade'}</option>
            {grades.map(g => <option key={g} value={g}>{g}</option>)}
          </select>
        </Field>
      </div>
      <dl className="grid grid-cols-1 gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
        <div className="flex gap-2"><dt className="shrink-0 text-muted-foreground">From</dt><dd className="break-all text-foreground">{part.file}</dd></div>
        <div className="flex gap-2"><dt className="shrink-0 text-muted-foreground">3D model</dt><dd className="break-all text-foreground">{part.model !== undefined ? `Your CAD file, ${part.model}` : 'None: no CAD file was added'}</dd></div>
        {part.shape && <div className="flex gap-2"><dt className="shrink-0 text-muted-foreground">Size on the drawing</dt><dd className="break-all text-foreground">{shapeSummary(part.shape, part.holes)}</dd></div>}
        <div className="flex gap-2"><dt className="shrink-0 text-muted-foreground">Material on the drawing</dt><dd className="text-foreground">{part.materialRead ?? 'Not stated'}</dd></div>
        <div className="flex gap-2"><dt className="shrink-0 text-muted-foreground">Quantity</dt><dd className="tabular-nums text-foreground">{part.quantity}</dd></div>
        {part.processReason && <div className="flex gap-2 sm:col-span-2"><dt className="shrink-0 text-muted-foreground">Why this process</dt><dd className="text-foreground">{part.processReason}</dd></div>}
        {tolerances && <div className="flex gap-2 sm:col-span-2"><dt className="shrink-0 text-muted-foreground">Tolerances on the drawing</dt><dd className="text-foreground">{tolerances}</dd></div>}
        {part.unsure.length > 0 && (
          <div className="flex gap-2 sm:col-span-2">
            <dt className="shrink-0 text-muted-foreground">Not clear on the drawing</dt>
            <dd className="text-foreground"><ul className="list-disc space-y-1 pl-5">{part.unsure.map(point => <li key={point}>{point}</li>)}</ul></dd>
          </div>
        )}
      </dl>
      <p className={`text-sm ${cost.ok ? 'text-success' : 'text-muted-foreground'}`}>
        {cost.ok ? `Will be costed from your 3D model (${part.model ?? ''}).` : cost.why}
      </p>
    </li>
  );
}
