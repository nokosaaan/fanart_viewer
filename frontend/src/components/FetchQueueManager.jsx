import React, { useState } from 'react'
import { saveImagesChunked } from '../lib/saveImages'
import { notify } from '../lib/crossWindowSync'
import ProgressBar from './ProgressBar'

function timeAgo(ts){
  const s = Math.max(0, Math.floor((Date.now() - ts) / 1000))
  if(s < 60) return `${s}秒前`
  const m = Math.floor(s / 60)
  if(m < 60) return `${m}分前`
  const h = Math.floor(m / 60)
  if(h < 24) return `${h}時間前`
  return `${Math.floor(h / 24)}日前`
}

// Mailbox-style queue of fetched-but-not-yet-processed image candidates.
// Fetching an item's candidates (ScrollList's onFetch) enqueues an entry here
// instead of popping an inline modal — so an accidental click outside a modal
// backdrop can no longer discard results the user has to re-fetch. Entries
// stay here until explicitly saved or dismissed.
//
// Always an overlay in this same window, scoped to `currentPageItems` — the
// page the user is actually looking at. (A previous version could also pop
// out into its own browser window with a DB-wide "everything missing a
// preview" list instead, since a separate window has no access to
// currentPageItems — but that meant the bulk button's target set silently
// stopped matching what was visible on screen, which was confusing and
// pointless enough to just remove entirely rather than work around.)
//
// The actual bulk-fetch loop (bulkRunning/bulkProgress/bulkSummary,
// onRunBulkFetch/onCancelBulkFetch) is owned by App.jsx, not this
// component — so closing this panel (onClose) does NOT stop a bulk fetch
// already in progress; App.jsx stays mounted for the whole session and
// keeps the loop going, visible via its own header-menu badge even while
// this panel is closed. See App.jsx's runBulkFetch for the full reasoning.
export default function FetchQueueManager({ queue, onRemove, onClose, currentPageItems, onEnqueueFetch, bulkRunning, bulkProgress, bulkSummary, onRunBulkFetch, onCancelBulkFetch }){
  const [openId, setOpenId] = useState(queue.length > 0 ? queue[0].id : null)
  const [selectedUrls, setSelectedUrls] = useState(new Set())
  const [saving, setSaving] = useState(false)
  const [existingCount, setExistingCount] = useState(0)
  const [loadingExisting, setLoadingExisting] = useState(false)
  // Selection over the mailbox sidebar's own entries (not the candidate
  // images inside one entry, that's selectedUrls above) — for bulk-removing
  // several queue entries at once instead of one 🗑 click each. Purely
  // client-side (onRemove just filters App.jsx's in-memory fetchQueue), so
  // unlike ScrollList's bulk item delete there's no server round-trip or
  // partial-failure case to handle here.
  const [selectedEntryIds, setSelectedEntryIds] = useState(new Set())
  // Same 3 choices as ScrollList.jsx's per-item fetch-method dropdown,
  // applied uniformly to every item in this bulk run (unlike ScrollList's
  // own per-row auto-default to Playwright for pixiv links, this one
  // selector covers a page's worth of items that may span several
  // domains, so there's no single "right" auto-default to pick for the
  // whole batch — the user picks one explicitly instead).
  const [bulkFetchMethod, setBulkFetchMethod] = useState('auto')
  const [workerState, setWorkerState] = useState(null)
  const [workerBusy, setWorkerBusy] = useState(false)

  // Poll background auto-fetch worker status while this panel is open
  React.useEffect(() => {
    let alive = true
    const fetchStatus = () => {
      fetch('/api/items/auto_fetch_worker/', { cache: 'no-store', credentials: 'same-origin' })
        .then(r => r.ok ? r.json() : null)
        .then(data => { if (alive && data) setWorkerState(data) })
        .catch(() => {})
    }
    fetchStatus()
    const timer = setInterval(fetchStatus, 4000)
    return () => { alive = false; clearInterval(timer) }
  }, [])

  async function toggleAutoWorker(nextEnabled) {
    setWorkerBusy(true)
    try {
      const resp = await fetch('/api/items/auto_fetch_worker/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ enabled: nextEnabled }),
      })
      if (resp.ok) {
        const data = await resp.json()
        setWorkerState(data)
      }
    } catch (_) {}
    finally {
      setWorkerBusy(false)
    }
  }

  async function resetAutoWorkerFailed() {
    setWorkerBusy(true)
    try {
      const resp = await fetch('/api/items/auto_fetch_worker/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ reset_failed: true }),
      })
      if (resp.ok) {
        const data = await resp.json()
        setWorkerState(data)
      }
    } catch (_) {}
    finally {
      setWorkerBusy(false)
    }
  }

  const openEntry = queue.find(q => q.id === openId) || null

  // Fetch existing preview count whenever openEntry changes
  React.useEffect(() => {
    if (!openEntry) {
      setExistingCount(0)
      return
    }
    // First check currentPageItems
    const matched = (currentPageItems || []).find(it => it && (it.id === openEntry.itemId || String(it.id) === String(openEntry.itemId)))
    if (matched && matched.preview_count != null) {
      setExistingCount(matched.preview_count)
    }
    // Also fetch live to be exact
    setLoadingExisting(true)
    fetch(`/api/items/${openEntry.itemId}/previews/`, { cache: 'no-store' })
      .then(r => r.ok ? r.json() : [])
      .then(list => {
        if (Array.isArray(list)) setExistingCount(list.length)
      })
      .catch(() => {})
      .finally(() => setLoadingExisting(false))
  }, [openEntry?.itemId, openId, currentPageItems])

  React.useEffect(() => {
    function onPreviewUpdated(ev) {
      if (!openEntry || !ev || !ev.detail) return
      if (String(ev.detail.id) !== String(openEntry.itemId)) return
      fetch(`/api/items/${openEntry.itemId}/previews/`, { cache: 'no-store' })
        .then(r => r.ok ? r.json() : [])
        .then(list => {
          if (Array.isArray(list)) setExistingCount(list.length)
        })
        .catch(() => {})
    }
    window.addEventListener('item-preview-updated', onPreviewUpdated)
    return () => window.removeEventListener('item-preview-updated', onPreviewUpdated)
  }, [openEntry?.itemId])

  // This page's not-yet-fetched items.
  const pendingItems = (currentPageItems || []).filter(it => it && !it.has_preview && it.link)

  function openEntryFor(entry){
    setOpenId(entry.id)
    setSelectedUrls(new Set())
  }

  function toggleEntrySelect(id){
    setSelectedEntryIds(prev => {
      const next = new Set(prev)
      if(next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }
  function toggleSelectAllEntries(){
    setSelectedEntryIds(prev => prev.size === queue.length ? new Set() : new Set(queue.map(e => e.id)))
  }
  function bulkRemoveSelected(){
    const ids = [...selectedEntryIds]
    if(ids.length === 0) return
    const ok = window.confirm(`選択した${ids.length}件をキューから削除しますか？`)
    if(!ok) return
    ids.forEach(id => onRemove(id))
    if(openId != null && ids.includes(openId)){
      const remaining = queue.filter(q => !ids.includes(q.id))
      setOpenId(remaining.length > 0 ? remaining[0].id : null)
    }
    setSelectedEntryIds(new Set())
  }

  async function save(entry, images, { append = true } = {}){
    if(images.length === 0){ alert('画像を1枚以上選択してください'); return }
    if(!append && existingCount > 0){
      const ok = window.confirm(`アイテム #${entry.itemId} には現在 ${existingCount} 枚の画像があります。\nこれらをすべて削除して、今回の ${images.length} 枚で上書きしますか？`)
      if(!ok) return
    }
    setSaving(true)
    try{
      const { ok, body } = await saveImagesChunked(entry.itemId, images, { append })
      setSaving(false)
      if(!ok){
        console.warn('save_previews failed', body)
        alert('保存に失敗しました: ' + (body && body.detail ? body.detail : JSON.stringify(body)))
        return
      }
      notify('item-preview-updated', { id: entry.itemId })
      onRemove(entry.id)
      setSelectedUrls(new Set())
      const remaining = queue.filter(q => q.id !== entry.id)
      setOpenId(remaining.length > 0 ? remaining[0].id : null)
    }catch(e){
      setSaving(false)
      console.error(e)
      alert('保存に失敗しました: ' + (e && e.message ? e.message : String(e)))
    }
  }

  async function saveCombined(entries){
    if(!entries || entries.length === 0) return
    const targetItemId = entries[0].itemId
    // Combine images preserving order, deduplicating by URL
    const seenUrls = new Set()
    const combinedImages = []
    for(const ent of entries){
      for(const img of (ent.images || [])){
        if(img.url && !seenUrls.has(img.url)){
          seenUrls.add(img.url)
          combinedImages.push({ url: img.url, data_uri: img.data_uri })
        } else if(!img.url){
          combinedImages.push({ url: img.url, data_uri: img.data_uri })
        }
      }
    }
    if(combinedImages.length === 0){ alert('結合対象の画像がありません'); return }
    setSaving(true)
    try{
      // Always append to existing images
      const { ok, body } = await saveImagesChunked(targetItemId, combinedImages, { append: true })
      setSaving(false)
      if(!ok){
        console.warn('save_previews failed', body)
        alert('保存に失敗しました: ' + (body && body.detail ? body.detail : JSON.stringify(body)))
        return
      }
      notify('item-preview-updated', { id: targetItemId })
      // Remove all processed entries
      entries.forEach(ent => onRemove(ent.id))
      setSelectedUrls(new Set())
      const remaining = queue.filter(q => !entries.some(e => e.id === q.id))
      setOpenId(remaining.length > 0 ? remaining[0].id : null)
    }catch(e){
      setSaving(false)
      console.error(e)
      alert('保存に失敗しました: ' + (e && e.message ? e.message : String(e)))
    }
  }

  return (
    <div className="cgm-panel-backdrop" onClick={onClose}>
      <div className="cgm-panel" style={{width:820}} onClick={e=>e.stopPropagation()}>
        <div className="cgm-panel-header">
          <strong>取得キュー ({queue.length}件)</strong>
          <button className="cgm-panel-close" onClick={onClose}>✕</button>
        </div>

        <div className="cgm-panel-search" style={{display:'flex', alignItems:'center', gap:10, flexWrap:'wrap', borderBottom:'1px solid #334155', paddingBottom:8}}>
          <button
            type="button"
            className="btn"
            disabled={workerBusy || workerState === null}
            onClick={() => toggleAutoWorker(!(workerState && workerState.enabled))}
            style={{
              background: workerState && workerState.enabled ? '#16a34a' : '#334155',
              color: '#fff',
              fontWeight: 600,
              fontSize: 12,
              padding: '4px 10px',
            }}
            title="未取得アイテムの画像をバックグラウンドで自動fetch・保存するワーカーのON/OFFを切り替えます"
          >
            🤖 自動Fetch Worker: {workerState && workerState.enabled ? 'ON' : 'OFF'}
          </button>
          {workerState && (
            <span style={{fontSize:12, color:'#94a3b8'}}>
              未取得 {workerState.pending_count ?? 0}件
              {workerState.saved_count > 0 ? ` / 保存済 ${workerState.saved_count}件` : ''}
              {workerState.failed_count > 0 ? ` / 失敗 ${workerState.failed_count}件` : ''}
              {workerState.current_item_id ? ` · 処理中 #${workerState.current_item_id} (${workerState.current_method})` : ''}
              {workerState.last_error ? ` · 直近エラー: ${workerState.last_error}` : ''}
            </span>
          )}
          {workerState && workerState.failed_count > 0 && (
            <button
              type="button"
              className="btn"
              disabled={workerBusy}
              onClick={resetAutoWorkerFailed}
              style={{fontSize:11, padding:'2px 8px'}}
              title="失敗してスキップ中のアイテムを再試行対象に戻します"
            >
              失敗をリセット
            </button>
          )}
          <span style={{fontSize:11, color:'#64748b', marginLeft:'auto'}}>
            Pixiv/Poipiku→Playwright · Twitter→標準 · その他→gallery-dl
          </span>
        </div>

        <div className="cgm-panel-search" style={{display:'flex', alignItems:'center', gap:10, flexWrap:'wrap'}}>
          <select value={bulkFetchMethod} onChange={e=>setBulkFetchMethod(e.target.value)} disabled={bulkRunning} title="一括取得の手法を選択">
            <option value="auto">自動 (Pixiv/Poipiku=Playwright, その他=gallery-dl)</option>
            <option value="html">HTML scrape</option>
            <option value="api">Use API</option>
            <option value="playwright">Use Browser (Playwright)</option>
            <option value="gallerydl">gallery-dl</option>
          </select>
          <button className="btn" onClick={()=>onRunBulkFetch(pendingItems, bulkFetchMethod)} disabled={bulkRunning || pendingItems.length===0}>
            {bulkRunning
              ? `取得中… (${bulkProgress ? bulkProgress.done : 0}/${bulkProgress ? bulkProgress.total : pendingItems.length})`
              : `このページを一括取得 (${pendingItems.length}件)`}
          </button>
          {bulkRunning && (
            <button className="btn" onClick={onCancelBulkFetch}>キャンセル</button>
          )}
          {bulkRunning && bulkProgress && bulkProgress.total > 0 && (
            <ProgressBar done={bulkProgress.done} total={bulkProgress.total} />
          )}
          {!bulkRunning && bulkSummary && <span style={{fontSize:12, color:'#6b7280'}}>{bulkSummary}</span>}
          {bulkRunning && (
            <span style={{fontSize:12, color:'#6b7280'}}>パネルを閉じても処理は続きます</span>
          )}
          {!bulkRunning && !bulkSummary && pendingItems.length===0 && (currentPageItems || []).length>0 && (
            <span style={{fontSize:12, color:'#6b7280'}}>このページは全て取得済みです</span>
          )}
        </div>

        {queue.length === 0 ? (
          <div className="cgm-panel-body">
            <div className="cgm-empty-hint">キューは空です。画像を取得すると、ここに溜まっていきます。</div>
          </div>
        ) : (
          <div style={{display:'flex', minHeight:0, flex:'1 1 auto'}}>
            {/* Entry list (mailbox sidebar) */}
            <div style={{width:220, borderRight:'1px solid #f3f4f6', overflowY:'auto', flexShrink:0, display:'flex', flexDirection:'column'}}>
              <div style={{display:'flex', alignItems:'center', gap:6, padding:'8px 12px', borderBottom:'1px solid #f3f4f6', flexShrink:0}}>
                <label style={{display:'flex', alignItems:'center', gap:4, cursor:'pointer', fontSize:12, color:'#6b7280'}}>
                  <input
                    className="fv-checkbox-lg"
                    type="checkbox"
                    checked={selectedEntryIds.size > 0 && selectedEntryIds.size === queue.length}
                    ref={el => { if(el) el.indeterminate = selectedEntryIds.size > 0 && selectedEntryIds.size < queue.length }}
                    onChange={toggleSelectAllEntries}
                  />
                  全選択
                </label>
                {selectedEntryIds.size > 0 && (
                  <button className="btn" style={{marginLeft:'auto', background:'#a33', color:'#fff', padding:'4px 8px', fontSize:12}} onClick={bulkRemoveSelected}>
                    {selectedEntryIds.size}件削除
                  </button>
                )}
              </div>
              {queue.map(entry => (
                <div
                  key={entry.id}
                  onClick={()=>openEntryFor(entry)}
                  style={{
                    display:'flex', alignItems:'center', gap:8,
                    padding:'10px 12px', cursor:'pointer',
                    background: entry.id===openId ? '#eff6ff' : 'transparent',
                    borderBottom:'1px solid #f3f4f6',
                  }}
                >
                  <input
                    className="fv-checkbox-lg"
                    type="checkbox" checked={selectedEntryIds.has(entry.id)}
                    onClick={e=>e.stopPropagation()}
                    onChange={()=>toggleEntrySelect(entry.id)}
                  />
                  <div style={{flex:1, minWidth:0}}>
                    <div style={{fontSize:13, fontWeight:600}}>#{entry.itemId}</div>
                    <div style={{fontSize:12, color:'#6b7280'}}>{entry.images.length}件の候補 · {timeAgo(entry.fetchedAt)}</div>
                  </div>
                  <button
                    className="cgm-icon-btn cgm-icon-delete"
                    title="キューから削除"
                    onClick={e=>{ e.stopPropagation(); onRemove(entry.id); if(entry.id===openId){ const rest = queue.filter(q=>q.id!==entry.id); setOpenId(rest.length>0?rest[0].id:null) } }}
                    style={{flexShrink:0, fontSize:52, lineHeight:1, padding:'0 2px'}}
                  >🗑</button>
                </div>
              ))}
            </div>

            {/* Selected entry's candidate grid */}
            <div style={{flex:1, padding:16, overflowY:'auto'}}>
              {!openEntry ? (
                <div className="cgm-empty-hint">左のリストから項目を選んでください</div>
              ) : (() => {
                const sameItemEntries = queue.filter(q => q.itemId === openEntry.itemId)
                const totalCandInSameItem = sameItemEntries.reduce((sum, e) => sum + (e.images || []).length, 0)
                return (
                  <div>
                    <div style={{marginBottom:10, fontSize:13, color:'#374151', display:'flex', alignItems:'center', justifyContent:'space-between'}}>
                      <div>
                        <strong>アイテム #{openEntry.itemId}</strong> — {openEntry.images.length}件の候補 ({timeAgo(openEntry.fetchedAt)}取得)
                      </div>
                      {existingCount > 0 && (
                        <div style={{fontSize:12, background:'#dbeafe', color:'#1e40af', padding:'2px 8px', borderRadius:12, fontWeight:600}}>
                          登録済み画像: {existingCount}枚
                        </div>
                      )}
                    </div>

                    {/* Same-item multiple queues banner */}
                    {sameItemEntries.length > 1 && (
                      <div style={{marginBottom:12, padding:'10px 14px', background:'#f0fdf4', border:'1px solid #bbf7d0', borderRadius:6, display:'flex', alignItems:'center', justifyContent:'space-between', flexWrap:'wrap', gap:8}}>
                        <div style={{fontSize:12, color:'#166534'}}>
                          💡 このアイテムに関する候補がキュー内に計 <strong>{sameItemEntries.length} 件</strong> あります (合計 {totalCandInSameItem} 枚)。
                        </div>
                        <button
                          className="btn"
                          disabled={saving}
                          style={{background:'#16a34a', color:'#fff', fontSize:12, padding:'4px 10px'}}
                          onClick={()=>saveCombined(sameItemEntries)}
                          title="同一アイテムの全キューをまとめて末尾に追記・結合して取り込みます"
                        >
                          📦 全{sameItemEntries.length}件のキュー ({totalCandInSameItem}枚) をまとめて追記結合
                        </button>
                      </div>
                    )}

                    {existingCount > 0 && sameItemEntries.length <= 1 && (
                      <div style={{marginBottom:12, padding:'8px 12px', background:'#eff6ff', border:'1px solid #bfdbfe', borderRadius:6, fontSize:12, color:'#1e40af'}}>
                        ℹ️ このアイテムには既に <strong>{existingCount} 枚</strong> の画像が登録されています。「末尾に追記」を選ぶと、最後尾のインデックス（#{existingCount}以降）に結合されます。
                      </div>
                    )}

                    <div style={{display:'flex', gap:12, flexWrap:'wrap', maxHeight:420, overflow:'auto'}}>
                      {openEntry.images.map((img, i) => (
                        <label key={i} style={{width:160, border: selectedUrls.has(img.url) ? '2px solid #3b82f6' : '2px solid #e5e7eb', borderRadius:6, padding:8, cursor:'pointer'}}>
                          <div style={{height:120, display:'flex', alignItems:'center', justifyContent:'center', background:'#f3f4f6', borderRadius:4}}>
                            {img.data_uri ? (
                              <img src={img.data_uri} alt={`cand-${i}`} style={{maxWidth:'100%', maxHeight:'100%', borderRadius:3}} />
                            ) : (
                              <div style={{fontSize:12, color:'#9ca3af'}}>No preview</div>
                            )}
                          </div>
                          <div style={{marginTop:6, display:'flex', alignItems:'center', gap:6}}>
                            <input type="checkbox" checked={selectedUrls.has(img.url)} onChange={e=>{
                              const s = new Set(selectedUrls)
                              if(e.target.checked) s.add(img.url)
                              else s.delete(img.url)
                              setSelectedUrls(s)
                            }} />
                            <span style={{fontSize:11, color:'#6b7280'}}>{img.size ? Math.round(img.size/1024)+'KB' : ''}</span>
                            <a href={img.url} target="_blank" rel="noreferrer" style={{fontSize:11, color:'#2563eb', marginLeft:'auto'}} onClick={e=>e.stopPropagation()}>↗</a>
                          </div>
                        </label>
                      ))}
                    </div>

                    <div style={{marginTop:16, display:'flex', gap:8, alignItems:'center', flexWrap:'wrap'}}>
                      {existingCount > 0 ? (
                        <>
                          <button className="btn" style={{background:'#3b82f6', color:'#fff'}} disabled={saving}
                            onClick={()=>save(openEntry, openEntry.images.map(c=>({url:c.url, data_uri:c.data_uri})), { append: true })}
                            title="既存の画像の最後尾にすべて追記します"
                          >
                            ➕ 全選択して末尾に追記 ({openEntry.images.length}枚)
                          </button>
                          <button className="btn" disabled={saving || selectedUrls.size===0}
                            onClick={()=>save(openEntry, openEntry.images.filter(c=>selectedUrls.has(c.url)).map(c=>({url:c.url, data_uri:c.data_uri})), { append: true })}
                            title="選択した画像のみを最後尾に追記します"
                          >
                            ➕ 選択した {selectedUrls.size} 件を末尾に追記
                          </button>
                          <button className="btn btn-secondary" style={{color:'#b91c1c', borderColor:'#fca5a5'}} disabled={saving}
                            onClick={()=>save(openEntry, openEntry.images.map(c=>({url:c.url, data_uri:c.data_uri})), { append: false })}
                            title="既存の画像をすべて削除し、今回の画像で置き換えます"
                          >
                            🔄 既存画像を上書き
                          </button>
                        </>
                      ) : (
                        <>
                          <button className="btn" style={{background:'#3b82f6', color:'#fff'}} disabled={saving}
                            onClick={()=>save(openEntry, openEntry.images.map(c=>({url:c.url, data_uri:c.data_uri})), { append: false })}
                          >
                            全選択して追加 ({openEntry.images.length}枚)
                          </button>
                          <button className="btn" disabled={saving || selectedUrls.size===0}
                            onClick={()=>save(openEntry, openEntry.images.filter(c=>selectedUrls.has(c.url)).map(c=>({url:c.url, data_uri:c.data_uri})), { append: false })}
                          >
                            選択した {selectedUrls.size} 件を追加
                          </button>
                        </>
                      )}
                      <button className="btn" style={{marginLeft:'auto'}} onClick={()=>setSelectedUrls(new Set(openEntry.images.map(c=>c.url)))}>全選択</button>
                      <button className="btn" onClick={()=>setSelectedUrls(new Set())}>選択解除</button>
                    </div>
                  </div>
                )
              })()}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
