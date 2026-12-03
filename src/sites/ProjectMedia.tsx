import { useEffect, useRef, useState } from 'react';
import { MenuSelect } from '../editor/MenuSelect';
import { extractVideoAudio, inspectMedia, type VideoImportMode } from '../editor/audioMedia';
import { followingClips, isMediaClip } from '../editor/mediaClips';

import { AudioWaveform } from '../editor/AudioWaveform';
import { canReplaceMedia, mediaKind, mediaUsage, type MediaAsset as Asset, type EditorMediaContext } from '../editor/mediaActions';
// A file in another of the owner's projects (GET /api/assets). Using it copies it into this project first, so each
// project keeps owning its media; the other project is never changed.
type OwnerAsset = Asset & { project_id: string; project_title: string; url: string };
type Scope = 'project' | 'all';
const isAudio = (type: string) => type.startsWith('audio/');

// A card's picture: the image itself, a video's frame at 0.5 s, or a sound's waveform. Loaded only once the card is near
// the visible part of the list, so a large library costs nothing until it is browsed.
function MediaThumb({ asset, url }: { asset: Asset; url: string }) {
  const host = useRef<HTMLSpanElement>(null); const [near, setNear] = useState(false); const [failed, setFailed] = useState(false);
  useEffect(() => { const element = host.current; if (!element || near) return; const observer = new IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting)) setNear(true); }, { rootMargin: '200px' }); observer.observe(element); return () => observer.disconnect(); }, [near]);
  const glyph = asset.content_type.startsWith('video/') ? '▶' : isAudio(asset.content_type) ? '♪' : '▧';
  return <span ref={host} className="media-thumb" aria-hidden="true">
    {near && !failed && asset.content_type.startsWith('image/') ? <img src={url} alt="" loading="lazy" onError={() => setFailed(true)} />
      : near && !failed && asset.content_type === 'video/mp4' ? <video src={url + '#t=0.5'} muted playsInline preload="metadata" tabIndex={-1} onError={() => setFailed(true)} />
      : near && isAudio(asset.content_type) ? <span className="media-thumb-wave"><AudioWaveform src={url} /></span>
      : <i className="media-file-icon">{glyph}</i>}
    {typeof asset.metadata?.durationSeconds === 'number' && <em>{asset.metadata.durationSeconds.toFixed(1)} s</em>}
  </span>;
}
const mediaType = (type: string) => ({ 'image/png': 'PNG image', 'image/jpeg': 'JPEG image', 'image/webp': 'WebP image', 'video/mp4': 'MP4 video' }[type] ?? type);
const sizeLabel = (bytes: number) => bytes < 1000 ? `${bytes} B` : `${new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 }).format(bytes / (bytes < 1_000_000 ? 1000 : 1_000_000))} ${bytes < 1_000_000 ? 'KB' : 'MB'}`;

export function ProjectMedia({ projectId, open, readOnly, uploadAsset, document, selectedElement, onInsert, onReplace, onReplacementPreview, onSelectElement }: EditorMediaContext & {
  projectId: string; open: boolean; readOnly: boolean;
  uploadAsset: (file: File) => Promise<string>;
}) {
  const [assets, setAssets] = useState<Asset[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [filename, setFilename] = useState('');
  const [type, setType] = useState('all');
  const [selection, setSelection] = useState('');
  const [scope, setScope] = useState<Scope>('project');
  const [others, setOthers] = useState<OwnerAsset[] | null>(null);
  const [copying, setCopying] = useState(false);
  const [previewFailed, setPreviewFailed] = useState(false);
  const [pendingUpload, setPendingUpload] = useState<{file:File;mode:VideoImportMode;url?:string} | null>(null);
  const [shiftFollowing, setShiftFollowing] = useState(false);
  const operation = useRef<AbortController | null>(null);
  const importPanel = useRef<HTMLElement>(null);
  const importOpen = Boolean(pendingUpload);
  useEffect(() => {
    if (!importOpen) return;
    importPanel.current?.querySelector<HTMLElement>('button')?.focus();
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape' && !uploading) { event.preventDefault(); setPendingUpload(null); } };
    window.addEventListener('keydown',key);
    return () => { window.removeEventListener('keydown',key); input.current?.closest('section')?.querySelector<HTMLButtonElement>('.media-upload')?.focus(); };
  },[importOpen,uploading]);
  const latest = useRef({readOnly,document,onInsert,onReplace}); latest.current = {readOnly,document,onInsert,onReplace};
  useEffect(() => () => operation.current?.abort(), []);
  const input = useRef<HTMLInputElement>(null);
  const request = useRef(0);
  const path = `/api/projects/${encodeURIComponent(projectId)}/assets`;
  const refresh = async (signal?: AbortSignal) => {
    const current = ++request.current;
    setLoading(true); setError('');
    try {
      const response = await fetch(path, { signal });
      const value = await response.json();
      if (!response.ok) throw new Error(value.error ?? 'Could not load Project media.');
      if (!signal?.aborted && current === request.current) { setAssets(value); setLoaded(true); }
    } catch (e) {
      if (!signal?.aborted && current === request.current) setError(e instanceof Error ? e.message : 'Could not load Project media.');
    } finally {
      if (!signal?.aborted && current === request.current) setLoading(false);
    }
  };
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    void refresh(controller.signal);
    return () => controller.abort();
  }, [open, projectId]);
  const loadOthers = async (signal?: AbortSignal) => {
    setError('');
    try {
      const response = await fetch('/api/assets', { signal }); const value = await response.json();
      if (!response.ok) throw new Error(value.error ?? 'Could not load media from your other projects.');
      if (!signal?.aborted) setOthers((value as OwnerAsset[]).filter(asset => asset.project_id !== projectId));
    } catch (e) { if (!signal?.aborted) setError(e instanceof Error ? e.message : 'Could not load media from your other projects.'); }
  };
  useEffect(() => {
    if (!open || scope !== 'all') return;
    const controller = new AbortController(); void loadOthers(controller.signal); return () => controller.abort();
  }, [open, scope, projectId]);
  const matches = (asset: Asset) => asset.filename.toLocaleLowerCase().includes(filename.toLocaleLowerCase()) && (type === 'all' || asset.content_type.startsWith(`${type}/`));
  const filtered = assets.filter(matches);
  const filteredOthers = (others ?? []).filter(matches);
  const selected = scope === 'project' ? filtered.find(asset => asset.id === selection) : undefined;
  const foreign = scope === 'all' ? filteredOthers.find(asset => asset.id === selection) : undefined;
  const selectedUrl=selected ? `${path}/${encodeURIComponent(selected.id)}` : '';
  const usage=selected ? mediaUsage(document,selectedUrl) : null;
  useEffect(() => setPreviewFailed(false), [selected?.id, foreign?.id, open]);
  // Copies a file from another project into this one (the source is unchanged), then optionally inserts it.
  const copyForeign = async (insert: boolean) => {
    if (!foreign || readOnly || copying) return;
    setCopying(true); setError(''); setNotice('');
    try {
      const response = await fetch(`${path}/copy`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ projectId: foreign.project_id, assetId: foreign.id }) });
      const copied = await response.json(); if (!response.ok) throw new Error(copied.error ?? 'Could not copy this file into the project.');
      await refresh();
      if (insert) latest.current.onInsert(copied as Asset, `${path}/${encodeURIComponent(copied.id)}`);
      setNotice(insert ? `Copied “${foreign.filename}” into this project and inserted it.` : `Copied “${foreign.filename}” into this project.`);
      if (!insert) { setScope('project'); setSelection(copied.id); }
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setCopying(false); }
  };
  const upload = async (file: File, mode: VideoImportMode = 'video-only', savedUrl?: string) => {
    if (readOnly || uploading) return;
    setUploading(true); setError(''); setNotice('');
    try {
      const url = savedUrl ?? await uploadAsset(file);
      if (file.type === 'video/mp4') {
        try {
          const response = await fetch(url + '/preferences', {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({importMode:mode})});
          if (!response.ok) throw new Error('Preference save failed.');
        } catch {
          setPendingUpload({file,mode,url});
          throw new Error('The original video was saved. Retry Save import preference to keep your chosen audio option.');
        }
      }
      setPendingUpload(null);
      setNotice(`Uploaded “${file.name}”.`);
      setFilename(''); setType('all'); setSelection(url.split('/').pop() ?? '');
      await refresh();
    } catch (e) { setError(e instanceof Error ? e.message : 'Upload failed.'); }
    finally { setUploading(false); }
  };
  const prepareUpload = async (file: File) => {
    if (readOnly || uploading) return;
    if (file.type !== 'video/mp4') { await upload(file); return; }
    setUploading(true); setError('');
    try {
      const info = await inspectMedia(file);
      if (info.hasAudio) setPendingUpload({file,mode:'video-only'});
      else { setUploading(false); await upload(file); }
    } catch (error) { setError(error instanceof Error ? error.message : String(error)); }
    finally { setUploading(false); }
  };
  const insertSelected = async () => {
    if (!selected || readOnly || uploading) return;
    if (selected.content_type !== 'video/mp4') { onInsert(selected,selectedUrl); return; }
    const baseline = document, controller = new AbortController(); operation.current = controller;
    setUploading(true); setError('');
    try {
      if (selected.metadata?.importMode !== 'audio-only') {
        const info=await inspectMedia(selectedUrl,controller.signal);
        if (latest.current.readOnly || latest.current.document !== baseline) throw new Error('The composition changed. Select the asset again.');
        latest.current.onInsert({...selected,metadata:{...selected.metadata,durationSeconds:info.durationSeconds}},selectedUrl);
        return;
      }
      const file = await extractVideoAudio(selectedUrl,selected.filename,controller.signal);
      const url = await uploadAsset(file); controller.signal.throwIfAborted();
      const info = await fetch(url+'/info'); if (!info.ok) throw new Error('Could not read the extracted audio metadata.');
      const asset: Asset = {id:url.split('/').pop()!,filename:file.name,content_type:file.type,size:file.size,created_at:new Date().toISOString(),metadata:await info.json()};
      await refresh();
      if (latest.current.readOnly || latest.current.document !== baseline) throw new Error('The composition changed during extraction. The audio is saved in Media; select it to insert.');
      latest.current.onInsert(asset,url);
    } catch (error) { if (!controller.signal.aborted) setError(error instanceof Error ? error.message : String(error)); }
    finally { if (operation.current === controller) { operation.current = null; setUploading(false); } }
  };
  const replaceSelected = async () => {
    if (!selected || !selectedElement || readOnly || uploading) return;
    const baseline = document, controller = new AbortController(); operation.current = controller;
    setUploading(true); setError('');
    try {
      const duration = shiftFollowing && isMediaClip(selectedElement) ? (await inspectMedia(selectedUrl,controller.signal)).durationSeconds : undefined;
      if (latest.current.readOnly || latest.current.document !== baseline) throw new Error('The composition changed. Select the replacement again.');
      latest.current.onReplace(selected,selectedUrl,shiftFollowing,duration);
    } catch (error) { if (!controller.signal.aborted) setError(error instanceof Error ? error.message : String(error)); }
    finally { if (operation.current === controller) { operation.current = null; setUploading(false); } }
  };
  const followers = selectedElement && isMediaClip(selectedElement) && selected && shiftFollowing && canReplaceMedia(selectedElement,selected) ? followingClips(document,selectedElement) : [];
  useEffect(() => { onReplacementPreview?.(open ? followers.map(item=>item.id) : []); }, [open,selection,shiftFollowing,document,selectedElement?.id]);
  return <section aria-labelledby="sites-media-title" className="sites-media-panel">
    <header className="media-library-heading"><h2 id="sites-media-title"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7h18v13H3ZM3 7V4h7l2 3" /></svg>Media library</h2>
      <div className="media-scope" role="tablist" aria-label="Media scope">
        <button type="button" role="tab" aria-selected={scope === 'project'} onClick={() => { setScope('project'); setSelection(''); }}>This project</button>
        <button type="button" role="tab" aria-selected={scope === 'all'} onClick={() => { setScope('all'); setSelection(''); }}>All projects</button>
      </div>
      <button className="media-refresh" aria-label="Refresh media" title="Refresh media library" disabled={loading || uploading} onClick={() => void refresh()}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 10a8 8 0 1 0-2 8M20 4v6h-6" /></svg><span>Refresh media</span></button>
    </header>
    <div className="sites-media-controls">
      <label>Find media<input aria-label="Find media by filename" placeholder="Search filenames" type="search" value={filename} onChange={event => setFilename(event.target.value)} /></label>
      <label>Media type<MenuSelect value={type} onChange={event => setType(event.target.value)}><option value="all">All media</option><option value="image">Images</option><option value="video">Videos</option><option value="audio">Audio</option></MenuSelect></label>
      <input ref={input} aria-label="Upload Project media" type="file" hidden accept="image/png,image/jpeg,image/webp,video/mp4,audio/wav,audio/mpeg,audio/mp4,.wav,.mp3,.m4a" disabled={readOnly || uploading || loading} onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void prepareUpload(file); }} />
      <button className="media-upload" disabled={readOnly || uploading || loading} onClick={() => input.current?.click()}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 16V3m-5 5 5-5 5 5M4 16v5h16v-5" /></svg>{uploading ? 'Uploading…' : 'Upload media…'}</button>
    </div>
    <small>PNG, JPEG or WebP up to 10 MB; MP4 up to 100 MB; WAV, MP3 or AAC M4A up to 32 MB.</small>
    {pendingUpload && <section ref={importPanel} aria-label="Video import options" className="audio-import-options">
      <h3>Import {pendingUpload.file.name}</h3><p>The original video is preserved. Choose how it will insert into this project.</p>
      <label>Insert as<MenuSelect aria-label="Video import mode" value={pendingUpload.mode} disabled={uploading} onChange={event=>setPendingUpload({...pendingUpload,mode:event.target.value as VideoImportMode})}><option value="video-only">Video only</option><option value="with-audio">Video with audio</option><option value="audio-only">Audio only</option></MenuSelect></label>
      <button disabled={uploading || readOnly} onClick={()=>void upload(pendingUpload.file,pendingUpload.mode,pendingUpload.url)}>{pendingUpload.url?'Save import preference':'Import video'}</button><button disabled={uploading} onClick={()=>setPendingUpload(null)}>Cancel</button>
    </section>}
    {readOnly && <p className="sites-media-message">Uploads are unavailable in this read-only view.</p>}
    {uploading && <p role="status">Uploading media…</p>}
    {/* Confirmations are for assistive tech; the new file in the list is the visible result. */}
    {notice && <p className="visually-hidden" role="status">{notice}</p>}
    {error && <p role="alert">{error} Your existing media remains listed. Use Refresh media to retry loading.</p>}
    {loading && <p role="status">Loading Project media…</p>}
    {scope === 'project' && loaded && <p className="sites-media-count" role="status">{filtered.length} of {assets.length} files</p>}
    {scope === 'project' && loaded && !assets.length && <p>The media library is empty. Select Upload media to add a file.</p>}
    {scope === 'project' && assets.length > 0 && !filtered.length && <p>No loaded media matches these filters.</p>}
    {scope === 'all' && (others === null ? <p role="status">Loading media from your other projects…</p> : <p className="sites-media-count" role="status">{filteredOthers.length} of {others.length} files in other projects</p>)}
    {scope === 'all' && others !== null && !others.length && <p>Your other projects have no media yet.</p>}
    {copying && <p role="status">Copying into this project…</p>}
    <div className="sites-media-content">

      <section className="sites-media-preview" aria-label="Media preview">{foreign ? <>
        <h3>{foreign.filename}</h3>
        <dl><dt>Project</dt><dd>{foreign.project_title}</dd><dt>Type</dt><dd>{mediaType(foreign.content_type)}</dd><dt>Size</dt><dd>{foreign.size.toLocaleString()} bytes</dd><dt>Uploaded</dt><dd><time dateTime={foreign.created_at}>{new Date(foreign.created_at).toLocaleString()}</time></dd></dl>
        {previewFailed ? <p>Preview unavailable. The file’s metadata remains available.</p> : foreign.content_type.startsWith('image/') ? <img key={foreign.id} src={foreign.url} alt={foreign.filename} onError={() => setPreviewFailed(true)} /> : foreign.content_type === 'video/mp4' ? <video key={foreign.id} src={foreign.url} controls playsInline preload="metadata" tabIndex={0} onError={() => setPreviewFailed(true)} /> : isAudio(foreign.content_type) ? <audio key={foreign.id} src={foreign.url} controls preload="metadata" onError={() => setPreviewFailed(true)} /> : <p>This media type has no browser preview.</p>}
        <p>Using this file copies it into this project; “{foreign.project_title}” keeps its own copy unchanged.</p>
        <div className="media-asset-actions">
          {!readOnly && mediaKind(foreign) && <button disabled={copying || uploading} onClick={() => void copyForeign(true)}>Copy into project &amp; insert</button>}
          {!readOnly && <button disabled={copying || uploading} onClick={() => void copyForeign(false)}>Copy into project</button>}
        </div>
      </> : selected ? <>
        <h3>{selected.filename}</h3>
        <dl><dt>Type</dt><dd>{mediaType(selected.content_type)}</dd><dt>Size</dt><dd>{selected.size.toLocaleString()} bytes</dd><dt>Uploaded</dt><dd><time dateTime={selected.created_at}>{new Date(selected.created_at).toLocaleString()}</time></dd></dl>
        {previewFailed ? <p>Preview unavailable. The file’s metadata remains available.</p> : selected.content_type.startsWith('image/') ? <img key={selected.id} src={`${path}/${encodeURIComponent(selected.id)}`} alt={selected.filename} onError={() => setPreviewFailed(true)} /> : selected.content_type === 'video/mp4' ? <video key={selected.id} src={`${path}/${encodeURIComponent(selected.id)}`} controls playsInline preload="metadata" tabIndex={0} onError={() => setPreviewFailed(true)} /> : selected.content_type.startsWith('audio/') ? <audio key={selected.id} src={selectedUrl} controls preload="metadata" onError={()=>setPreviewFailed(true)}/> : <p>This media type has no browser preview.</p>}
        {typeof selected.metadata?.durationSeconds === 'number' && <p>{selected.metadata.durationSeconds.toFixed(2)} s · SHA-256 {selected.metadata.sha256?.slice(0,12)}{selected.metadata.generation && ` · ${selected.metadata.generation.provider} / ${selected.metadata.generation.voiceName}`}</p>}
        {selected.content_type === 'video/mp4' && <p>Inserts as {{'video-only':'video only','with-audio':'video with audio','audio-only':'audio only'}[selected.metadata?.importMode ?? 'video-only']}.</p>}
        <div className="media-asset-actions">
          <button onClick={async()=>{try{setError('');const response=await fetch(selectedUrl);if(!response.ok)throw new Error('Could not download this asset.');const blob=await response.blob();const url=URL.createObjectURL(blob);const anchor=window.document.createElement('a');anchor.href=url;anchor.download=selected.filename;anchor.click();window.setTimeout(()=>URL.revokeObjectURL(url),30_000);}catch(error){setError(error instanceof Error?error.message:String(error));}}}>Download</button>
          {!readOnly && mediaKind(selected) && <button disabled={uploading} onClick={()=>void insertSelected()}>Insert asset</button>}
          {!readOnly && canReplaceMedia(selectedElement,selected) && <button disabled={uploading} onClick={()=>void replaceSelected()}>Replace selected asset</button>}
        </div>
        {!readOnly && selectedElement && isMediaClip(selectedElement) && canReplaceMedia(selectedElement,selected) && <div className="replacement-options"><label><input type="checkbox" checked={shiftFollowing} onChange={event=>setShiftFollowing(event.target.checked)} />Shift following clips</label>{shiftFollowing && <p>{followers.length ? `Moves ${followers.map(item=>item.name).join(', ')} in the same group. Highlighted in the timeline.` : 'No following clips in this group.'}</p>}</div>}
        {usage && <details className="media-usage"><summary>Used by {usage.elements.length} {usage.elements.length===1?'element':'elements'}{usage.scriptSegments.length?` and ${usage.scriptSegments.length} script segments`:''}{usage.background?' and canvas background':''}</summary>
          {usage.elements.map(element=><button key={element.id} onClick={()=>onSelectElement(element.id)}>{element.name || element.id}</button>)}
          {!usage.elements.length && !usage.scriptSegments.length && !usage.background && <p>Unused in this composition.</p>}
        </details>}
      </> : <p>Select a file to preview.</p>}</section>
      {scope === 'project' ? <ul className="sites-media-list" aria-label="Loaded Project media">{filtered.map(asset => <li key={asset.id}><button aria-pressed={selection === asset.id} onClick={() => setSelection(asset.id)}>
        <MediaThumb asset={asset} url={`${path}/${encodeURIComponent(asset.id)}`} /><b>{asset.filename}</b><span>{mediaType(asset.content_type)} · <span title={`${asset.size.toLocaleString()} bytes`}>{sizeLabel(asset.size)}</span></span><time dateTime={asset.created_at}>Uploaded {new Date(asset.created_at).toLocaleString()}</time>
      </button></li>)}</ul>
      : <ul className="sites-media-list" aria-label="Media in your other projects">{filteredOthers.map(asset => <li key={asset.project_id + '/' + asset.id}><button aria-pressed={selection === asset.id} onClick={() => setSelection(asset.id)}>
        <MediaThumb asset={asset} url={asset.url} /><b>{asset.filename}</b><span>{asset.project_title} · <span title={`${asset.size.toLocaleString()} bytes`}>{sizeLabel(asset.size)}</span></span><time dateTime={asset.created_at}>Uploaded {new Date(asset.created_at).toLocaleString()}</time>
      </button></li>)}</ul>}
    </div>
  </section>;
}
