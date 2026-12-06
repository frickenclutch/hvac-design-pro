import { useState, useEffect, useRef, useCallback } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Plus, Search, MapPin, Calendar, ArrowRight, Pencil, Check, X, Trash2, Building2, Home, GripVertical, ChevronDown, ChevronRight, RotateCcw, Minus, Cloud, CloudOff, UploadCloud, AlertTriangle, Globe, Lock, Send, ShieldCheck, Activity } from 'lucide-react';
import { api } from '../lib/api';
import { toast } from '../stores/useToastStore';
import SubmitForReviewModal from '../features/permits/SubmitForReviewModal';
import NewProjectModal from '../features/projects/components/NewProjectModal';
import EntityAuditModal from '../components/EntityAuditModal';
import newProjectPlaque from '../assets/brand/new-project-plaque.png';
import { useAccessPolicyStore } from '../stores/useAccessPolicyStore';
import {
  loadProjects as loadProjectsSynced,
  updateProject as updateProjectSynced,
  deleteProject as deleteProjectSynced,
  migrateLocalProjectToCloud,
  getCachedProjects,
  type Project,
} from '../features/projects/projectStorage';
import { scopedKey } from '../utils/storage';

interface TileLayout {
  order: string[];
  collapsed: Record<string, boolean>;
  tileScale: number;
}

const LAYOUT_KEY = 'hvac_project_layout';

function loadLayout(): TileLayout {
  try {
    const raw = localStorage.getItem(scopedKey(LAYOUT_KEY));
    if (!raw) return { order: [], collapsed: {}, tileScale: 1 };
    const parsed = JSON.parse(raw);
    return { order: parsed.order ?? [], collapsed: parsed.collapsed ?? {}, tileScale: parsed.tileScale ?? 1 };
  } catch {
    return { order: [], collapsed: {}, tileScale: 1 };
  }
}

function saveLayout(layout: TileLayout) {
  localStorage.setItem(scopedKey(LAYOUT_KEY), JSON.stringify(layout));
}

/** Reconcile saved order with actual project IDs — new projects at top, deleted ones removed */
function reconcileLayout(layout: TileLayout, projects: Project[]): TileLayout {
  const projectIds = new Set(projects.map(p => p.id));
  const validOrder = layout.order.filter(id => projectIds.has(id));
  const newIds = projects.map(p => p.id).filter(id => !validOrder.includes(id));
  const order = [...newIds, ...validOrder];

  const collapsed: Record<string, boolean> = {};
  for (const id of order) {
    if (layout.collapsed[id]) collapsed[id] = true;
  }

  return { order, collapsed, tileScale: layout.tileScale ?? 1 };
}

export default function Dashboard() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [layout, setLayout] = useState<TileLayout>({ order: [], collapsed: {}, tileScale: 1 });
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<Partial<Project>>({});
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const editNameRef = useRef<HTMLInputElement>(null);
  const navigate = useNavigate();

  // ── Drag state ─────────────────────────────────────────────────────────
  const [dragId, setDragId] = useState<string | null>(null);
  const [overId, setOverId] = useState<string | null>(null);

  // ── Share-to-community modal state ─────────────────────────────────────
  const [shareTarget, setShareTarget] = useState<Project | null>(null);
  const [shareSummary, setShareSummary] = useState('');
  const [shareSubmitting, setShareSubmitting] = useState(false);

  // ── Submit-for-permit-review modal state ───────────────────────────────
  const [reviewTarget, setReviewTarget] = useState<Project | null>(null);
  const [auditTarget, setAuditTarget] = useState<Project | null>(null);
  const canViewAudit = useAccessPolicyStore((s) => s.capabilities.canViewAudit);

  const openShare = (proj: Project) => {
    setShareTarget(proj);
    setShareSummary('');
  };
  const openReview = (proj: Project) => {
    if (proj.id.startsWith('proj-')) {
      toast.warning('This project is local-only. Click the cloud icon to sync it to D1 first, then submit for review.');
      return;
    }
    setReviewTarget(proj);
  };
  const submitShare = async (makePublic: boolean) => {
    if (!shareTarget) return;
    setShareSubmitting(true);
    try {
      await api.forumShareProject(shareTarget.id, makePublic, shareSummary.trim() || undefined);
      // Optimistic local update — patch the project's share state in
      // both the in-memory list and the localStorage cache so the tile
      // chip flips immediately without waiting for a re-fetch from D1.
      const targetId = shareTarget.id;
      const summary = shareSummary.trim();
      setProjects(prev => prev.map(p =>
        p.id === targetId
          ? { ...p, isPublic: makePublic, shareSummary: makePublic ? summary : undefined }
          : p
      ));
      toast.success(makePublic ? 'Shared to Community.' : 'Sharing turned off.');
      setShareTarget(null);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not update sharing.');
    } finally {
      setShareSubmitting(false);
    }
  };

  useEffect(() => {
    // Optimistic hydrate from cache first so the UI paints immediately…
    const cached = getCachedProjects();
    const savedLayout = loadLayout();
    const reconciled = reconcileLayout(savedLayout, cached);
    setProjects(cached);
    setLayout(reconciled);
    saveLayout(reconciled);

    // …then fetch from D1 in the background and reconcile.
    let cancelled = false;
    (async () => {
      const remote = await loadProjectsSynced();
      if (cancelled) return;
      setProjects(remote);
      setLayout(prev => {
        const next = reconcileLayout(prev, remote);
        saveLayout(next);
        return next;
      });
    })();
    return () => { cancelled = true; };
  }, []);

  // ── Project CRUD ───────────────────────────────────────────────────────
  const handleNewProjectSuccess = (newProject: Project) => {
    const updated = [newProject, ...projects.filter(p => p.id !== newProject.id)];
    setProjects(updated);
    setLayout(prev => {
      const next = { ...prev, order: [newProject.id, ...prev.order.filter(oid => oid !== newProject.id)] };
      saveLayout(next);
      return next;
    });
    navigate(`/project/${newProject.id}/cad`);
  };

  const startEditing = (proj: Project) => {
    setEditingId(proj.id);
    setEditDraft({ name: proj.name, address: proj.address, city: proj.city, type: proj.type });
    // Auto-expand if collapsed
    if (layout.collapsed[proj.id]) {
      toggleCollapse(proj.id);
    }
    setTimeout(() => editNameRef.current?.focus(), 50);
  };

  const saveEdit = async () => {
    if (!editingId) return;
    const id = editingId;
    const patch = { ...editDraft };
    // Optimistic in-memory update — util handles cache + remote sync
    setProjects(prev => prev.map(p => p.id === id ? { ...p, ...patch } : p));
    setEditingId(null);
    setEditDraft({});
    const synced = await updateProjectSynced(id, patch);
    if (synced) {
      setProjects(prev => prev.map(p => p.id === id ? synced : p));
    }
  };

  const cancelEdit = () => {
    setEditingId(null);
    setEditDraft({});
    setConfirmDeleteId(null);
  };

  const deleteProject = async (id: string) => {
    const victim = projects.find(p => p.id === id);
    if (!victim) return;
    const layoutSnapshot = layout;
    setConfirmDeleteId(null);
    // Optimistic removal for a snappy tile — restored below if the server
    // refuses the delete, so the UI never lies about what D1 contains.
    setProjects(prev => prev.filter(p => p.id !== id));
    if (editingId === id) cancelEdit();
    setLayout(prev => {
      const next = { ...prev, order: prev.order.filter(oid => oid !== id), collapsed: { ...prev.collapsed } };
      delete next.collapsed[id];
      saveLayout(next);
      return next;
    });
    const ok = await deleteProjectSynced(id);
    if (!ok) {
      setProjects(prev => (prev.some(p => p.id === id) ? prev : [...prev, victim]));
      setLayout(() => {
        saveLayout(layoutSnapshot);
        return layoutSnapshot;
      });
      toast.error(`Delete failed — "${victim.name}" was not removed.`);
    }
  };

  const migrateToCloud = async (id: string) => {
    const synced = await migrateLocalProjectToCloud(id);
    if (!synced) return;
    setProjects(prev => prev.map(p => p.id === id ? synced : p));
    setLayout(prev => {
      const next = { ...prev, order: prev.order.map(oid => oid === id ? synced.id : oid), collapsed: { ...prev.collapsed } };
      if (prev.collapsed[id]) {
        next.collapsed[synced.id] = true;
        delete next.collapsed[id];
      }
      saveLayout(next);
      return next;
    });
  };

  // ── Tile layout ────────────────────────────────────────────────────────
  const toggleCollapse = (id: string) => {
    setLayout(prev => {
      const next = { ...prev, collapsed: { ...prev.collapsed, [id]: !prev.collapsed[id] } };
      if (!next.collapsed[id]) delete next.collapsed[id];
      saveLayout(next);
      return next;
    });
  };

  const resetLayout = () => {
    const fresh: TileLayout = { order: projects.map(p => p.id), collapsed: {}, tileScale: 1 };
    setLayout(fresh);
    saveLayout(fresh);
  };

  const adjustTileScale = (delta: number) => {
    setLayout(prev => {
      const next = { ...prev, tileScale: Math.round(Math.min(1.25, Math.max(0.65, (prev.tileScale ?? 1) + delta)) * 100) / 100 };
      saveLayout(next);
      return next;
    });
  };

  // ── Drag-to-reorder ────────────────────────────────────────────────────
  const onDragStart = useCallback((e: React.PointerEvent, projectId: string) => {
    e.preventDefault();
    e.stopPropagation();
    setDragId(projectId);

    const target = e.currentTarget as HTMLElement;
    target.setPointerCapture(e.pointerId);

    const onMove = (me: PointerEvent) => {
      // Hit-test: which tile is under the cursor?
      const els = document.elementsFromPoint(me.clientX, me.clientY);
      for (const el of els) {
        const tileEl = (el as HTMLElement).closest('[data-project-id]');
        if (tileEl) {
          const targetId = tileEl.getAttribute('data-project-id');
          if (targetId && targetId !== projectId) {
            setOverId(targetId);
            return;
          }
        }
      }
      setOverId(null);
    };

    const onUp = () => {
      setDragId(null);
      setOverId(prev => {
        if (prev) {
          // Commit the reorder
          setLayout(layout => {
            const arr = [...layout.order];
            const fromIdx = arr.indexOf(projectId);
            const toIdx = arr.indexOf(prev);
            if (fromIdx !== -1 && toIdx !== -1) {
              arr.splice(fromIdx, 1);
              arr.splice(toIdx, 0, projectId);
              const next = { ...layout, order: arr };
              saveLayout(next);
              return next;
            }
            return layout;
          });
        }
        return null;
      });
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  }, []);

  // ── Whole-tile open ────────────────────────────────────────────────────
  // Clicking anywhere on a tile that isn't its own control (buttons, links,
  // inputs, the drag handle) opens the workspace — same destination as the
  // "Open Workspace" link, which stays the keyboard/screen-reader path.
  const onTileClick = (e: React.MouseEvent<HTMLDivElement>, projectId: string) => {
    if (editingId === projectId) return;
    const target = e.target as HTMLElement;
    if (target.closest('a, button, input, select, textarea, [data-no-tile-open]')) return;
    // Don't hijack a text selection (e.g. copying the address).
    if (window.getSelection()?.toString()) return;
    navigate(`/project/${projectId}/cad`);
  };

  // ── Sorted + filtered projects ─────────────────────────────────────────
  const sortedProjects = layout.order
    .map(id => projects.find(p => p.id === id))
    .filter((p): p is Project => !!p);

  const filtered = searchQuery
    ? sortedProjects.filter(p =>
        p.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
        p.address.toLowerCase().includes(searchQuery.toLowerCase()) ||
        p.city.toLowerCase().includes(searchQuery.toLowerCase())
      )
    : sortedProjects;

  return (
    <div className="px-4 py-6 pt-8 md:p-8 md:pt-12 h-full flex flex-col overflow-y-auto">
      <header className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 mb-8 md:mb-10">
        <div>
          <h2 className="text-2xl md:text-3xl font-bold text-white mb-1 md:mb-2">Project Workspace</h2>
          <p className="text-slate-400 text-sm md:text-base">Manage your active load calculations and duct designs.</p>
        </div>
        <button
          onClick={() => setIsModalOpen(true)}
          aria-label="New Project"
          className="portal-button relative overflow-hidden rounded-full min-h-[44px] p-[3px] flex items-center flex-shrink-0 transition-transform duration-200 hover:scale-105"
        >
          {/* Rotating conic rim — square layer sized past the pill's diagonal
              so the spin never uncovers a corner */}
          <span aria-hidden className="absolute left-1/2 top-1/2 w-64 h-64 -translate-x-1/2 -translate-y-1/2">
            <span className="portal-ring absolute inset-0" />
          </span>
          {/* Machined New Project plaque — the button face (icon + language
              baked into the artwork, stadium alpha matches rounded-full) */}
          <img src={newProjectPlaque} alt="" className="relative z-10 h-11 w-auto max-w-none rounded-full" />
        </button>
      </header>

      <NewProjectModal
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        onSuccess={handleNewProjectSuccess}
      />

      <div className="flex items-center gap-4 mb-8">
        <div className="relative flex-1 max-w-md">
          <Search className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-slate-500" />
          <input
            type="text"
            placeholder="Search projects..."
            value={searchQuery}
            onChange={e => setSearchQuery(e.target.value)}
            className="w-full bg-slate-900/80 border border-slate-700/50 rounded-2xl py-3 pl-12 pr-4 text-slate-200 placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/50 transition-all font-medium"
          />
        </div>
        {projects.length > 0 && (
          <div className="flex items-center gap-1">
            <button
              onClick={() => adjustTileScale(-0.1)}
              className="p-2 rounded-xl text-slate-500 hover:text-slate-300 hover:bg-slate-800/50 transition-colors"
              title="Shrink tiles"
            >
              <Minus className="w-3.5 h-3.5" />
            </button>
            <span className="text-[10px] text-slate-500 font-mono w-8 text-center">{Math.round((layout.tileScale ?? 1) * 100)}%</span>
            <button
              onClick={() => adjustTileScale(0.1)}
              className="p-2 rounded-xl text-slate-500 hover:text-slate-300 hover:bg-slate-800/50 transition-colors"
              title="Grow tiles"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
            <div className="w-px h-5 bg-slate-800 mx-1" />
            <button
              onClick={resetLayout}
              className="flex items-center gap-1.5 text-slate-500 hover:text-slate-300 text-xs font-medium px-3 py-2 rounded-xl hover:bg-slate-800/50 transition-colors"
              title="Reset tile order, scale, and expand all"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Reset</span>
            </button>
          </div>
        )}
      </div>

      {projects.length === 0 ? (
        <div className="flex-1 flex flex-col items-center justify-center text-center pb-20">
          <div className="w-20 h-20 rounded-3xl bg-slate-800/50 border border-slate-700/50 flex items-center justify-center mb-6">
            <Plus className="w-8 h-8 text-slate-600" />
          </div>
          <h3 className="text-xl font-bold text-slate-300 mb-2">No projects yet</h3>
          <p className="text-slate-500 mb-6 max-w-sm">Create your first project to start designing HVAC systems with Manual J calculations and CAD drawings.</p>
          <button
            onClick={() => setIsModalOpen(true)}
            className="bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold py-3 px-8 rounded-full transition-all"
          >
            Create First Project
          </button>
        </div>
      ) : (
        <div className="pb-20 grid grid-cols-1 lg:grid-cols-2 gap-6 lg:gap-8 auto-rows-min" style={{ zoom: layout.tileScale ?? 1 }}>
          {filtered.map(proj => {
            const isEditing = editingId === proj.id;
            const isCollapsed = !!layout.collapsed[proj.id] && !isEditing;
            const isDragging = dragId === proj.id;
            const isDropTarget = overId === proj.id && dragId !== null;

            return (
              <div
                key={proj.id}
                data-project-id={proj.id}
                onClick={e => onTileClick(e, proj.id)}
                className={`glass-panel rounded-3xl transition-all duration-200 group relative ${isEditing ? '' : 'cursor-pointer'} ${
                  isDragging ? 'opacity-50 scale-[1.02] ring-2 ring-emerald-500/40 shadow-[0_0_30px_rgba(0,0,0,0.5)] z-50' : ''
                } ${isDropTarget ? 'ring-2 ring-emerald-500/60 ring-offset-2 ring-offset-slate-950' : ''
                } ${isCollapsed ? '' : 'hover:border-emerald-500/30'}`}
              >
                {/* ── Tile Header (always visible) ──────────────────────── */}
                <div className={`flex items-center gap-3 ${isCollapsed ? 'px-5 py-3' : 'px-6 pt-5 pb-2'}`}>
                  {/* Drag handle */}
                  <div
                    data-no-tile-open
                    onPointerDown={e => onDragStart(e, proj.id)}
                    className="cursor-grab active:cursor-grabbing p-1 rounded-md text-slate-600 hover:text-slate-400 hover:bg-slate-800/50 transition-colors touch-none"
                    title="Drag to reorder"
                  >
                    <GripVertical className="w-4 h-4" />
                  </div>

                  {/* Project name */}
                  <h3 className={`font-bold text-white flex-1 truncate ${isCollapsed ? 'text-sm' : 'text-xl group-hover:text-emerald-300'} transition-colors`}>
                    {proj.name}
                  </h3>

                  {/* Badges */}
                  <span className="bg-slate-800 px-2 py-0.5 rounded-md text-slate-300 text-xs flex-shrink-0">
                    {proj.type === 'Residential' ? 'Res' : proj.type === 'Commercial' ? 'Com' : proj.type}
                  </span>
                  <span className={`text-[10px] font-bold uppercase tracking-wider px-2.5 py-0.5 rounded-full flex-shrink-0 ${proj.status === 'Completed' ? 'bg-slate-800 text-slate-300' : 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/30'}`}>
                    {proj.status}
                  </span>
                  <SyncStatusChip project={proj} onMigrate={migrateToCloud} />
                  {proj.isPublic && (
                    <Link
                      to={`/community/${proj.id}`}
                      onClick={(e) => e.stopPropagation()}
                      title="Shared to Community — click to open public view"
                      className="flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full flex-shrink-0 bg-violet-500/10 text-violet-400 border border-violet-500/30 hover:bg-violet-500/20 transition-colors"
                    >
                      <Globe className="w-3 h-3" />
                      <span className="hidden lg:inline">Shared</span>
                    </Link>
                  )}

                  {/* Collapse/expand toggle */}
                  {!isEditing && (
                    <button
                      onClick={() => toggleCollapse(proj.id)}
                      className="p-1 rounded-lg text-slate-500 hover:text-slate-200 hover:bg-slate-800/80 transition-colors"
                      title={isCollapsed ? 'Expand tile' : 'Collapse tile'}
                    >
                      {isCollapsed ? <ChevronRight className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                    </button>
                  )}

                  {/* Quick open (collapsed only) */}
                  {isCollapsed && (
                    <Link
                      to={`/project/${proj.id}/cad`}
                      className="p-1 rounded-lg text-emerald-500 hover:text-emerald-400 hover:bg-emerald-500/10 transition-colors"
                      title="Open Workspace"
                    >
                      <ArrowRight className="w-4 h-4" />
                    </Link>
                  )}
                </div>

                {/* ── Expanded content ──────────────────────────────────── */}
                {!isCollapsed && (
                  <div className="px-6 pb-6">
                    {isEditing ? (
                      <>
                        {/* Editable name */}
                        <input
                          ref={editNameRef}
                          value={editDraft.name ?? ''}
                          onChange={e => setEditDraft(d => ({ ...d, name: e.target.value }))}
                          onKeyDown={e => { if (e.key === 'Enter') saveEdit(); if (e.key === 'Escape') cancelEdit(); }}
                          className="text-xl font-bold text-white bg-slate-800/60 border border-slate-600/50 rounded-xl px-3 py-1.5 mb-2 w-full focus:outline-none focus:ring-2 focus:ring-emerald-500/50"
                          placeholder="Project name"
                        />

                        {/* Editable type */}
                        <div className="flex gap-2 mb-4">
                          <button
                            onClick={() => setEditDraft(d => ({ ...d, type: 'Residential' }))}
                            className={`flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-bold transition-all ${editDraft.type === 'Residential' ? 'bg-emerald-500/10 border border-emerald-500/50 text-emerald-400' : 'bg-slate-800 border border-slate-700 text-slate-400 hover:border-slate-600'}`}
                          >
                            <Home className="w-3 h-3" /> Residential
                          </button>
                          <button
                            onClick={() => setEditDraft(d => ({ ...d, type: 'Commercial' }))}
                            className={`flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-bold transition-all ${editDraft.type === 'Commercial' ? 'bg-emerald-500/10 border border-emerald-500/50 text-emerald-400' : 'bg-slate-800 border border-slate-700 text-slate-400 hover:border-slate-600'}`}
                          >
                            <Building2 className="w-3 h-3" /> Commercial
                          </button>
                        </div>

                        {/* Editable address / city */}
                        <div className="grid grid-cols-2 gap-3 mb-4">
                          <input
                            value={editDraft.address ?? ''}
                            onChange={e => setEditDraft(d => ({ ...d, address: e.target.value }))}
                            onKeyDown={e => { if (e.key === 'Enter') saveEdit(); if (e.key === 'Escape') cancelEdit(); }}
                            className="bg-slate-800/60 border border-slate-600/50 rounded-xl px-3 py-1.5 text-sm text-slate-200 focus:outline-none focus:ring-2 focus:ring-emerald-500/50"
                            placeholder="Address"
                          />
                          <input
                            value={editDraft.city ?? ''}
                            onChange={e => setEditDraft(d => ({ ...d, city: e.target.value }))}
                            onKeyDown={e => { if (e.key === 'Enter') saveEdit(); if (e.key === 'Escape') cancelEdit(); }}
                            className="bg-slate-800/60 border border-slate-600/50 rounded-xl px-3 py-1.5 text-sm text-slate-200 focus:outline-none focus:ring-2 focus:ring-emerald-500/50"
                            placeholder="City"
                          />
                        </div>

                        {/* Save / Cancel / Delete */}
                        <div className="flex items-center gap-2 border-t border-slate-800/50 pt-4">
                          <button
                            onClick={saveEdit}
                            disabled={!editDraft.name?.trim()}
                            className="flex items-center gap-1.5 bg-emerald-500/10 text-emerald-400 border border-emerald-500/30 px-4 py-2 rounded-xl text-sm font-semibold hover:bg-emerald-500/20 transition-all disabled:opacity-40"
                          >
                            <Check className="w-4 h-4" /> Save
                          </button>
                          <button
                            onClick={cancelEdit}
                            className="flex items-center gap-1.5 text-slate-400 hover:text-white px-4 py-2 rounded-xl text-sm font-semibold hover:bg-slate-800 transition-all"
                          >
                            <X className="w-4 h-4" /> Cancel
                          </button>
                          <div className="flex-1" />
                          {confirmDeleteId === proj.id ? (
                            <div className="flex items-center gap-2">
                              <span className="text-xs text-red-400/80 font-medium">Delete this project?</span>
                              <button
                                onClick={() => deleteProject(proj.id)}
                                className="flex items-center gap-1.5 bg-red-500/15 text-red-400 border border-red-500/40 px-3 py-2 rounded-xl text-sm font-semibold hover:bg-red-500/25 transition-all"
                              >
                                <Trash2 className="w-4 h-4" /> Delete
                              </button>
                              <button
                                onClick={() => setConfirmDeleteId(null)}
                                className="text-slate-400 hover:text-white px-3 py-2 rounded-xl text-sm font-semibold hover:bg-slate-800 transition-all"
                              >
                                Keep
                              </button>
                            </div>
                          ) : (
                            <button
                              onClick={() => setConfirmDeleteId(proj.id)}
                              className="flex items-center gap-1.5 text-red-400/60 hover:text-red-400 hover:bg-red-500/10 px-3 py-2 rounded-xl text-sm font-semibold transition-all"
                              title="Delete project"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          )}
                        </div>
                      </>
                    ) : (
                      <>
                        {/* Hover-visible action row: activity, submit for review, share, edit */}
                        <div className="flex justify-end -mt-1 mb-2 gap-1">
                          {canViewAudit && (
                            <button
                              onClick={() => setAuditTarget(proj)}
                              className="p-1.5 rounded-lg text-slate-500 hover:text-emerald-400 hover:bg-emerald-500/10 transition-colors opacity-0 group-hover:opacity-100"
                              title="Activity — every action on this project"
                            >
                              <Activity className="w-3.5 h-3.5" />
                            </button>
                          )}
                          <button
                            onClick={() => openReview(proj)}
                            className="p-1.5 rounded-lg text-slate-500 hover:text-amber-400 hover:bg-amber-500/10 transition-colors opacity-0 group-hover:opacity-100"
                            title="Submit for permit review"
                          >
                            <ShieldCheck className="w-3.5 h-3.5" />
                          </button>
                          <button
                            onClick={() => openShare(proj)}
                            className="p-1.5 rounded-lg text-slate-500 hover:text-violet-400 hover:bg-violet-500/10 transition-colors opacity-0 group-hover:opacity-100"
                            title="Share to Community"
                          >
                            <Globe className="w-3.5 h-3.5" />
                          </button>
                          <button
                            onClick={() => startEditing(proj)}
                            className="p-1.5 rounded-lg text-slate-500 hover:text-white hover:bg-slate-700/50 transition-colors opacity-0 group-hover:opacity-100"
                            title="Edit project details"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </button>
                        </div>

                        <div className="grid grid-cols-2 gap-4 mb-8">
                          <div className="flex items-center gap-2 text-slate-400 text-sm">
                            <MapPin className="w-4 h-4 text-slate-500" />
                            <span className="truncate">{proj.address}{proj.city ? `, ${proj.city}` : ''}</span>
                          </div>
                          <div className="flex items-center gap-2 text-slate-400 text-sm">
                            <Calendar className="w-4 h-4 text-slate-500" />
                            <span>{new Date(proj.date).toLocaleDateString()}</span>
                          </div>
                        </div>

                        <div className="flex justify-end border-t border-slate-800/50 pt-4 mt-auto">
                          <Link to={`/project/${proj.id}/cad`} className="flex items-center gap-2 text-emerald-400 hover:text-emerald-300 font-semibold group-hover:gap-3 transition-all">
                            Open Workspace <ArrowRight className="w-4 h-4" />
                          </Link>
                        </div>
                      </>
                    )}
                  </div>
                )}

                <div className="absolute -inset-1 bg-gradient-to-r from-emerald-500/0 via-emerald-500/0 to-emerald-500/0 group-hover:via-emerald-500/5 blur-none group-hover:blur-2xl transition-all duration-700 pointer-events-none rounded-3xl" />
              </div>
            );
          })}
        </div>
      )}

      {/* ── Submit-for-permit-review modal ───────────────────────────────── */}
      {reviewTarget && (
        <SubmitForReviewModal
          project={reviewTarget}
          onClose={() => setReviewTarget(null)}
          onSubmitted={(submissionId) => {
            setReviewTarget(null);
            toast.success(`Submission #${submissionId.slice(0, 8)} created. Track status under /permits.`);
          }}
        />
      )}

      {/* ── Per-project activity log ─────────────────────────────────────── */}
      <EntityAuditModal
        isOpen={!!auditTarget}
        onClose={() => setAuditTarget(null)}
        entityType="project"
        entityId={auditTarget?.id ?? ''}
        label={auditTarget?.name ?? ''}
        context={auditTarget ? [auditTarget.address, auditTarget.city, auditTarget.state].filter(Boolean).join(', ') || undefined : undefined}
      />

      {/* ── Share-to-Community modal ─────────────────────────────────────── */}
      {shareTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm" onClick={() => setShareTarget(null)}>
          <div className="glass-panel rounded-2xl border border-slate-700/60 max-w-lg w-full p-6" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center gap-2 mb-2">
              <Globe className="w-5 h-5 text-violet-400" />
              <h3 className="text-lg font-bold text-white">Share to Community</h3>
            </div>
            <p className="text-xs text-slate-400 mb-4">
              Sharing makes <span className="font-semibold text-slate-200">{shareTarget.name}</span> visible to anyone authenticated on the platform. They can comment but never edit. The summary you write below is what they'll see — your raw client name and address are never exposed.
            </p>
            <textarea
              value={shareSummary}
              onChange={(e) => setShareSummary(e.target.value)}
              placeholder="What are you working on? What kind of help would you find useful? (≥ 20 chars, ≤ 2000)"
              rows={5}
              className="w-full bg-slate-900/60 border border-slate-700/50 rounded-xl px-3 py-2 text-sm text-slate-200 placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-violet-400/50 resize-y mb-3"
            />
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <span className="text-[10px] text-slate-500">{shareSummary.length} / 2000</span>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => submitShare(false)}
                  disabled={shareSubmitting}
                  className="flex items-center gap-1.5 text-slate-400 hover:text-white px-3 py-2 rounded-xl text-xs font-bold uppercase tracking-wider hover:bg-slate-800 transition-all disabled:opacity-50"
                  title="Withdraw sharing"
                >
                  <Lock className="w-3 h-3" /> Make private
                </button>
                <button
                  onClick={() => setShareTarget(null)}
                  className="text-slate-400 hover:text-white px-3 py-2 rounded-xl text-xs font-bold uppercase tracking-wider hover:bg-slate-800 transition-all"
                >Cancel</button>
                <button
                  onClick={() => submitShare(true)}
                  disabled={shareSubmitting || shareSummary.trim().length < 20 || shareSummary.length > 2000}
                  className="flex items-center gap-1.5 bg-violet-500/10 text-violet-400 border border-violet-500/30 px-4 py-2 rounded-xl text-xs font-bold uppercase tracking-wider hover:bg-violet-500/20 transition-all disabled:opacity-50"
                >
                  <Send className="w-3.5 h-3.5" /> {shareSubmitting ? 'Sharing…' : 'Share publicly'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ── Sync status chip ─────────────────────────────────────────────────────────
// One-click migration for `local_only` projects to D1. Shows the current sync
// state so the user always knows whether a project is safe in the cloud.
function SyncStatusChip({
  project,
  onMigrate,
}: {
  project: Project;
  onMigrate: (id: string) => void | Promise<void>;
}) {
  const status = project.syncStatus;

  if (status === 'synced') {
    return (
      <span
        title="Synced to cloud"
        className="flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full flex-shrink-0 bg-slate-800/60 text-slate-400 border border-slate-700/50"
      >
        <Cloud className="w-3 h-3" />
        <span className="hidden lg:inline">Cloud</span>
      </span>
    );
  }

  if (status === 'pending') {
    return (
      <span
        title="Syncing…"
        className="flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full flex-shrink-0 bg-amber-500/10 text-amber-400 border border-amber-500/20"
      >
        <UploadCloud className="w-3 h-3 animate-pulse" />
        <span className="hidden lg:inline">Syncing</span>
      </span>
    );
  }

  if (status === 'error') {
    return (
      <button
        type="button"
        onClick={(e) => { e.stopPropagation(); onMigrate(project.id); }}
        title="Sync failed — click to retry"
        className="flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full flex-shrink-0 bg-red-500/10 text-red-400 border border-red-500/30 hover:bg-red-500/20 transition-colors"
      >
        <AlertTriangle className="w-3 h-3" />
        <span className="hidden lg:inline">Retry</span>
      </button>
    );
  }

  // local_only — offer migration
  return (
    <button
      type="button"
      onClick={(e) => { e.stopPropagation(); onMigrate(project.id); }}
      title="Saved locally only — click to sync to cloud"
      className="flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full flex-shrink-0 bg-amber-500/10 text-amber-400 border border-amber-500/30 hover:bg-amber-500/20 transition-colors"
    >
      <CloudOff className="w-3 h-3" />
      <span className="hidden lg:inline">Local</span>
    </button>
  );
}
