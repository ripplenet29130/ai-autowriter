import { useEffect, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Check, Pencil, Send, Trash2, Upload, X } from 'lucide-react';
import toast from 'react-hot-toast';
import { articleReviewService } from '../../services/articleReviewService';
import type { ReviewArticlePayload } from '../../types';
import { normalizeMarkdownForPreview } from '../../shared/previewMarkdown';

const PENDING_HIGHLIGHT = 'pending-comment';
type SelectionOffsets = { start: number; end: number; text: string };

/** 選択範囲を本文先頭からの文字位置に変換する（黄色・緑のマーカーが付け直されても位置がずれない） */
function toOffsets(root: HTMLElement, selected: Range): SelectionOffsets {
  const range = document.createRange();
  range.selectNodeContents(root);
  // 本文の外までドラッグされた場合は、本文の範囲に収める
  if (selected.compareBoundaryPoints(Range.START_TO_START, range) > 0) range.setStart(selected.startContainer, selected.startOffset);
  if (selected.compareBoundaryPoints(Range.END_TO_END, range) < 0) range.setEnd(selected.endContainer, selected.endOffset);
  const before = document.createRange();
  before.selectNodeContents(root);
  before.setEnd(range.startContainer, range.startOffset);
  const start = before.toString().length; const text = range.toString();
  return { start, end: start + text.length, text };
}

/** 文字位置から選択範囲を復元する。本文が変わって文が一致しないときは null */
function toRange(root: HTMLElement, { start, end, text }: SelectionOffsets): Range | null {
  const range = document.createRange(); const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let position = 0; let started = false; let node: Node | null;
  while ((node = walker.nextNode())) {
    const length = node.nodeValue?.length ?? 0;
    if (!started && start < position + length) { range.setStart(node, start - position); started = true; }
    if (started && end <= position + length) { range.setEnd(node, end - position); return range.toString() === text ? range : null; }
    position += length;
  }
  return null;
}

export function ReviewPage({ token }: { token: string }) {
  const [review, setReview] = useState<ReviewArticlePayload | null>(null); const [name, setName] = useState(() => localStorage.getItem(`reviewer:${token}`) || ''); const [comment, setComment] = useState(''); const [selection, setSelection] = useState(''); const [selectionOffsets, setSelectionOffsets] = useState<SelectionOffsets | null>(null); const [mode, setMode] = useState<'preview'|'edit'>('preview'); const [error, setError] = useState(''); const [busy, setBusy] = useState(false); const [editingCommentId, setEditingCommentId] = useState<string | null>(null); const [editingCommentBody, setEditingCommentBody] = useState(''); const contentRef = useRef<HTMLDivElement>(null);
  const load = async () => { try { setReview(await articleReviewService.getReview(token)); } catch (e) { setError(e instanceof Error ? e.message : '共有リンクを開けません'); } };
  useEffect(() => { void load(); }, [token]);
  const canComment = review?.permission === 'comment' || review?.permission === 'edit'; const canEdit = review?.permission === 'edit';
  useEffect(() => {
    if (mode !== 'preview' || !review || !contentRef.current) return;
    // 解決済みコメントも本文との対応を確認できるよう、マーカーは残す。
    // 同一箇所に未解決コメントがある場合は、未解決の黄色を優先する。
    const markerStatuses = new Map<string, 'open' | 'resolved'>();
    review.comments.forEach(comment => {
      const text = comment.selectedText?.trim();
      if (text && (comment.status === 'open' || !markerStatuses.has(text))) markerStatuses.set(text, comment.status);
    });
    const selectedTexts = [...markerStatuses.keys()];
    if (!selectedTexts.length) return;
    const pattern = new RegExp(selectedTexts.sort((a, b) => b.length - a.length).map(text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'g');
    const walker = document.createTreeWalker(contentRef.current, NodeFilter.SHOW_TEXT, { acceptNode: node => node.parentElement?.closest('mark') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT });
    const textNodes: Text[] = []; let node: Node | null;
    while ((node = walker.nextNode())) textNodes.push(node as Text);
    textNodes.forEach(textNode => {
      const value = textNode.nodeValue || ''; if (!pattern.test(value)) { pattern.lastIndex = 0; return; } pattern.lastIndex = 0;
      const fragment = document.createDocumentFragment(); let lastIndex = 0;
      value.replace(pattern, (match, offset: number) => { fragment.append(value.slice(lastIndex, offset)); const marker = document.createElement('mark'); marker.className = `rounded px-0.5 text-inherit ${markerStatuses.get(match) === 'resolved' ? 'bg-green-200' : 'bg-yellow-200'}`; marker.textContent = match; fragment.append(marker); lastIndex = offset + match.length; return match; });
      fragment.append(value.slice(lastIndex)); textNode.replaceWith(fragment); pattern.lastIndex = 0;
    });
  }, [mode, review]);
  // コメント欄にフォーカスが移るとブラウザの選択色は消えるため、入力中の対象箇所を別途色付けする。
  // マーカーの付け直し（上の effect）でテキストノードが入れ替わるので、その後に範囲を復元する。
  useEffect(() => {
    if (!selection || !selectionOffsets || mode !== 'preview' || !contentRef.current || typeof Highlight === 'undefined' || !CSS.highlights) return;
    const range = toRange(contentRef.current, selectionOffsets);
    if (!range) return;
    CSS.highlights.set(PENDING_HIGHLIGHT, new Highlight(range));
    return () => { CSS.highlights.delete(PENDING_HIGHLIGHT); };
  }, [selection, selectionOffsets, mode, review]);
  const select = () => { const selected = window.getSelection(); const text = selected?.toString().trim() || ''; if (selected?.rangeCount && text && contentRef.current?.contains(selected.anchorNode)) { setSelection(text); setSelectionOffsets(toOffsets(contentRef.current, selected.getRangeAt(0))); } };
  const selectAfterTouch = () => { window.setTimeout(select, 0); };
  useEffect(() => { const handleSelectionChange = () => { window.setTimeout(select, 0); }; document.addEventListener('selectionchange', handleSelectionChange); return () => document.removeEventListener('selectionchange', handleSelectionChange); });
  const post = async () => { if (!review || !name.trim() || !selection || !comment.trim()) return; setBusy(true); try { const { comment: created } = await articleReviewService.createComment(token, { field:'content', selectedText:selection, body:comment, authorName:name.trim() }); localStorage.setItem(`reviewer:${token}`, name.trim()); setReview({ ...review, comments:[...review.comments, created] }); setComment(''); setSelection(''); window.getSelection()?.removeAllRanges(); } catch(e) { setError(e instanceof Error ? e.message : 'コメントを保存できません'); } finally { setBusy(false); } };
  const resolve = async (id:string, status:'open'|'resolved') => { if (!review) return; const commenter = review.comments.find(c => c.id === id); const resolverName = name.trim() || commenter?.authorName; if (!resolverName) { setError('コメント記入者名を入力してください'); return; } try { const { comment: changed } = await articleReviewService.resolveComment(token,id,resolverName,status); setReview({ ...review, comments:review.comments.map(c=>c.id===id?changed:c) }); } catch(e) { setError(e instanceof Error ? e.message : '更新できません'); } };
  const startCommentEdit = (id: string, body: string) => { setEditingCommentId(id); setEditingCommentBody(body); };
  const cancelCommentEdit = () => { setEditingCommentId(null); setEditingCommentBody(''); };
  const saveCommentEdit = async (id: string) => { if (!review || !editingCommentBody.trim()) return; const commenter = review.comments.find(c => c.id === id); const editorName = name.trim() || commenter?.authorName; if (!editorName) { setError('コメント記入者名を入力してください'); return; } setBusy(true); try { const { comment: changed } = await articleReviewService.updateComment(token, id, editorName, editingCommentBody.trim()); localStorage.setItem(`reviewer:${token}`, editorName); setReview({ ...review, comments: review.comments.map(c => c.id === id ? changed : c) }); cancelCommentEdit(); toast.success('コメントを更新しました'); } catch (e) { setError(e instanceof Error ? e.message : 'コメントを更新できません'); } finally { setBusy(false); } };
  const remove = async (id:string) => { if (!review || !confirm('このコメントを消去しますか？')) return; try { await articleReviewService.deleteComment(token,id); setReview({ ...review, comments:review.comments.filter(c=>c.id!==id) }); } catch(e) { setError(e instanceof Error ? e.message : '消去できません'); } };
  const save = async (draft: ReviewArticlePayload['article']) => { if (!review) return; setBusy(true); try { const result=await articleReviewService.updateArticle(token,name.trim() || '編集者',draft,typeof review.article.updatedAt==='string'?review.article.updatedAt:undefined); setReview({...review,article:result.article}); toast.success('保存しました'); } catch(e) { setError(e instanceof Error?e.message:'保存できません'); } finally {setBusy(false);} };
  const publish = async (draft: ReviewArticlePayload['article'], status: 'draft' | 'publish') => { if (!review) return; if (status === 'publish' && !confirm('WordPressで公開します。よろしいですか？')) return; setBusy(true); try { const saved = await articleReviewService.updateArticle(token, name.trim() || '編集者', draft, typeof review.article.updatedAt === 'string' ? review.article.updatedAt : undefined); setReview({ ...review, article: saved.article }); const result = await articleReviewService.publishToWordPress(token, status); toast.success(status === 'publish' ? 'WordPressで公開しました' : 'WordPressの下書きを更新しました'); if (result.url) window.open(result.url, '_blank', 'noopener,noreferrer'); } catch (e) { setError(e instanceof Error ? e.message : 'WordPress投稿に失敗しました'); } finally { setBusy(false); } };
  if (!review) return <main className="min-h-screen grid place-items-center bg-gray-50 p-4"><p className="rounded-lg bg-white p-6 shadow">{error || 'レビューを読み込み中…'}</p></main>;
  const comments = [...review.comments].sort((first, second) => (first.status === second.status ? 0 : first.status === 'open' ? -1 : 1));
  const markerVersion = review.comments.map(comment => `${comment.id}:${comment.status}`).join('|');
  return <main className="min-h-screen bg-slate-50"><header className="border-b bg-white px-5 py-4"><div className="mx-auto flex max-w-7xl justify-between"><b>記事レビュー</b><span className="text-sm text-slate-500">{review.permission==='view'?'確認のみ':review.permission==='comment'?'コメント可':'編集・投稿可'}</span></div></header><div className="mx-auto grid max-w-7xl grid-cols-1 gap-6 p-5 lg:items-start lg:grid-cols-[1fr_320px]"><article className="rounded-xl border bg-white p-6 pb-64 shadow-sm"><div className="mb-6 flex items-center justify-between gap-3">{canEdit?<div className="inline-flex rounded-lg bg-slate-100 p-1"><button onClick={()=>setMode('preview')} className={`rounded px-3 py-2 text-sm ${mode==='preview'?'bg-white shadow':''}`}>プレビュー</button><button onClick={()=>setMode('edit')} className={`rounded px-3 py-2 text-sm ${mode==='edit'?'bg-white shadow':''}`}>編集</button></div>:<span/>}</div>{canEdit&&mode==='edit'?<Editor article={review.article} onSave={save} onPublish={publish} busy={busy}/>:<><h1 className="mb-6 text-3xl font-bold">{review.article.title}</h1><div key={markerVersion} ref={contentRef} onMouseUp={select} onTouchEnd={selectAfterTouch} className="article-prose select-text"><ReactMarkdown remarkPlugins={[remarkGfm]}>{normalizeMarkdownForPreview(review.article.content)}</ReactMarkdown></div></>}</article><aside className="h-fit self-start rounded-xl border bg-white shadow-sm lg:sticky lg:top-5 lg:max-h-[calc(100vh-2.5rem)] lg:overflow-y-auto"><div className="border-b p-4 font-semibold">コメント</div>{comments.length?comments.map(c=><div className="space-y-2 border-b p-4" key={c.id}><div className="flex justify-between text-sm"><b>{c.authorName}</b><span className={c.status==='resolved'?'text-green-600':'text-amber-600'}>{c.status==='resolved'?'解決済み':'未解決'}</span></div><p className="border-l-2 border-blue-300 pl-2 text-xs text-gray-500">{c.selectedText}</p>{editingCommentId===c.id?<textarea className="input-field w-full text-sm" rows={3} value={editingCommentBody} onChange={e=>setEditingCommentBody(e.target.value)} autoFocus/>:<p className="text-sm">{c.body}</p>}{canComment&&<div className="flex flex-wrap items-center justify-between gap-2"><div className="flex gap-2">{editingCommentId===c.id?<><button onClick={()=>saveCommentEdit(c.id)} disabled={!editingCommentBody.trim()||busy} className="flex items-center gap-1 rounded border border-blue-200 px-2 py-1 text-xs text-blue-700"><Check className="w-3.5"/>保存</button><button onClick={cancelCommentEdit} disabled={busy} className="flex items-center gap-1 rounded border px-2 py-1 text-xs text-slate-600"><X className="w-3.5"/>キャンセル</button></>:<button onClick={()=>startCommentEdit(c.id,c.body)} className="flex items-center gap-1 text-xs text-blue-700"><Pencil className="w-3.5"/>編集</button>}<button onClick={()=>remove(c.id)} disabled={busy} className="flex items-center gap-1 text-xs text-red-600"><Trash2 className="w-3.5"/>コメントを削除</button></div><button onClick={()=>resolve(c.id,c.status==='open'?'resolved':'open')} disabled={busy} className="rounded border px-3 py-1 text-xs text-blue-700">{c.status==='open'?'解決にする':'未解決に戻す'}</button></div>}</div>):<p className="p-4 text-sm text-gray-500">コメントはありません。</p>}</aside></div>{canComment&&mode==='preview'&&<div className="fixed inset-x-0 bottom-0 border-t bg-white/95 p-4 shadow-2xl"><div className="mx-auto max-w-4xl rounded-xl border bg-white p-4"><div className="mb-3 flex items-center justify-between"><p className="text-sm text-slate-600">{!name.trim()?'コメント記入者名をご記入いただくとコメントを入力できます':selection?`「${selection}」へのコメント`:'本文を選択するとコメントを入力できます'}</p><button onClick={()=>{setSelection('');setComment('');window.getSelection()?.removeAllRanges();}} className="rounded border px-2 py-1 text-xs text-slate-600">選択範囲をリセット</button></div><div className="flex flex-col gap-3 sm:flex-row"><input className="input-field sm:w-48" placeholder="コメント記入者名" value={name} onChange={e=>setName(e.target.value)}/><textarea className="input-field flex-1" rows={2} disabled={!name.trim()||!selection} placeholder="コメントを入力" value={comment} onChange={e=>setComment(e.target.value)}/><button className="btn-primary flex items-center justify-center gap-2" disabled={!name.trim()||!selection||!comment.trim()||busy} onClick={post}><Send className="w-4"/>コメントを投稿</button></div></div></div>}{error&&<p className="fixed top-4 left-1/2 -translate-x-1/2 rounded bg-red-600 px-4 py-2 text-white">{error}</p>}</main>;
}
function Editor({article,onSave,onPublish,busy}:{article:ReviewArticlePayload['article'];onSave:(a:ReviewArticlePayload['article'])=>void;onPublish:(a:ReviewArticlePayload['article'],status:'draft'|'publish')=>void;busy:boolean}){const[d,setD]=useState(article);const[publishStatus,setPublishStatus]=useState<'draft'|'publish'>('draft');useEffect(()=>setD(article),[article]);return <div className="space-y-4"><input className="input-field text-xl font-bold" value={d.title} onChange={e=>setD({...d,title:e.target.value})}/><textarea className="input-field h-[60vh] font-mono" value={d.content} onChange={e=>setD({...d,content:e.target.value})}/><div className="flex justify-end"><button className="btn-primary flex gap-2" disabled={busy} onClick={()=>onSave(d)}><Check className="w-4"/>保存</button></div><div className="flex flex-col items-end gap-3 border-t pt-4"><p className="text-sm font-medium text-gray-700">公開設定</p><div className="flex flex-wrap justify-end gap-4 text-sm"><label className="flex items-center gap-2"><input type="radio" checked={publishStatus==='draft'} onChange={()=>setPublishStatus('draft')}/>下書き</label><label className="flex items-center gap-2"><input type="radio" checked={publishStatus==='publish'} onChange={()=>setPublishStatus('publish')}/>今すぐ公開</label></div><button className="btn-primary flex gap-2" disabled={busy} onClick={()=>onPublish(d,publishStatus)}><Upload className="w-4"/>投稿を実行</button></div></div>}
