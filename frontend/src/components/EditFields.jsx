import React, { useState, useEffect, useRef, useCallback } from 'react'
import CharacterPicker from './CharacterPicker'
import RegionAnnotator from './RegionAnnotator'
import { getPlatformIcon } from '../lib/platformIcon'
import { saveItemFields, saveCharacterRegions } from '../lib/itemFieldsApi'
import { handleGroupingResponse } from '../lib/groupChoice'
import { getAllSituations, saveCustomSituation, DEFAULT_SITUATIONS } from '../lib/situations'

const SECTION = {
  label: { color:'#94a3b8', fontSize:11, fontWeight:600, letterSpacing:'0.08em', textTransform:'uppercase', marginBottom:6, display:'block' },
  wrap:  { marginBottom:16, background:'#0f172a', borderRadius:8, padding:'12px 14px' },
}

const chipStyle = {
  background:'#1e3a5f', color:'#93c5fd', borderRadius:4,
  padding:'5px 10px', fontSize:13, display:'inline-flex', alignItems:'center', gap:6,
}

// Match list-mode .situation-chip colors in styles.css
const SITUATION_COLORS = {
  SOLO:     { bg: '#dc2626', tint: 'rgba(220, 38, 38, 0.16)', text: '#fca5a5', border: '#dc2626' },
  CP:       { bg: '#f59e0b', tint: 'rgba(245, 158, 11, 0.16)', text: '#fcd34d', border: '#f59e0b' },
  MULTIPLE: { bg: '#16a34a', tint: 'rgba(22, 163, 74, 0.16)',  text: '#86efac', border: '#16a34a' },
  PARODY:   { bg: '#3b82f6', tint: 'rgba(59, 130, 246, 0.16)', text: '#93c5fd', border: '#3b82f6' },
  R18:      { bg: '#ec4899', tint: 'rgba(236, 72, 153, 0.16)', text: '#f9a8d4', border: '#ec4899' },
}

function getSituationButtonStyle(value, selected, compact) {
  const c = SITUATION_COLORS[(value || '').toUpperCase()]
  const baseBg = compact ? '#1e293b' : '#0f172a'
  return {
    padding: compact ? '3px 7px' : '8px 16px',
    borderRadius: compact ? 4 : 6,
    border: 'none',
    cursor: 'pointer',
    fontSize: compact ? 11 : 13,
    fontWeight: selected ? 600 : 500,
    background: selected ? (c ? c.bg : '#3b82f6') : (c ? c.tint : baseBg),
    color: selected ? '#fff' : (c ? c.text : '#94a3b8'),
    outline: selected
      ? `2px solid ${c ? '#fff' : (compact ? '#60a5fa' : '#3b82f6')}`
      : `1px solid ${c ? c.border : '#334155'}`,
  }
}

// Renders text with #hashtags visually distinguished, so a quick glance
// confirms whether _extract_full_text actually captured the hashtags a
// post used (the signal _match_hashtags relies on) rather than requiring
// the user to compare against the source tweet by eye. The split pattern
// mirrors the backend's own extraction regex exactly (item/views.py's
// `_HASHTAG_RE = re.compile(r'#(\w+)', re.UNICODE)`) — \w in Python is
// Unicode-aware (matches Japanese letters too), so this uses \p{L}\p{N}_
// with the `u` flag as JS's equivalent. Previously this used a much more
// permissive `#[^\s#]+` pattern (stops only at whitespace/#), so e.g.
// "#鬼滅の刃/劇場版" was highlighted in full even though the backend only
// ever matches up to the slash ("鬼滅の刃") — misleadingly implying more
// was recognized than actually gets matched by _match_hashtags.
function HighlightedText({ text }){
  const parts = String(text || '').split(/(#[\p{L}\p{N}_]+)/gu)
  return parts.map((part, i) => (
    part.startsWith('#')
      ? <span key={i} style={{color:'#93c5fd', fontWeight:600, userSelect:'text', WebkitUserSelect:'text'}}>{part}</span>
      : <React.Fragment key={i}>{part}</React.Fragment>
  ))
}

function TagField({ label, hint, list, setList, allOptions, setAllOptions, selectPlaceholder }){
  const [query, setQuery] = useState('')
  const [focused, setFocused] = useState(false)

  const available = allOptions.filter(t=>!list.includes(t))
  const q = query.trim().toLowerCase()
  const filtered = q ? available.filter(t=>t.toLowerCase().includes(q)) : available
  const exactExists = q && [...available, ...list].some(t=>t.toLowerCase()===q)

  function addExisting(t){
    if(!list.includes(t)) setList(prev=>[...prev, t])
    setQuery('')
  }

  function addNew(){
    const t = query.trim()
    if(!t) return
    if(!list.includes(t)) setList(prev=>[...prev, t])
    if(!allOptions.includes(t)) setAllOptions(prev=>[...prev, t].sort())
    setQuery('')
  }

  return (
    <div style={SECTION.wrap}>
      <label style={SECTION.label}>{label}</label>
      {hint && <div style={{fontSize:12, color:'#64748b', marginBottom:8}}>{hint}</div>}
      <div style={{display:'flex', flexWrap:'wrap', gap:6, marginBottom:8, minHeight:28}}>
        {list.length === 0
          ? <span style={{fontSize:13, color:'#475569'}}>未選択</span>
          : list.map(t=>(
            <span key={t} style={chipStyle}>
              {t}
              <button onClick={()=>setList(prev=>prev.filter(x=>x!==t))}
                style={{border:'none', background:'none', cursor:'pointer', padding:0, lineHeight:1, fontSize:16, color:'#93c5fd'}}>×</button>
            </span>
          ))}
      </div>
      <div style={{position:'relative'}}>
        <input
          style={{width:'100%', background:'#1e293b', color:'#f1f5f9', border:'1px solid #334155',
            borderRadius:6, padding:'9px 12px', fontSize:14, boxSizing:'border-box'}}
          placeholder={selectPlaceholder}
          value={query}
          onChange={e=>setQuery(e.target.value)}
          onFocus={()=>setFocused(true)}
          onBlur={()=>setTimeout(()=>setFocused(false), 150)}
          onKeyDown={e=>{
            if(e.key!=='Enter') return
            if(filtered.length===1) addExisting(filtered[0])
            else if(q && !exactExists) addNew()
          }}
        />
        {focused && (
          <div style={{position:'absolute', top:'100%', left:0, right:0, marginTop:4, background:'#1e293b',
            border:'1px solid #334155', borderRadius:6, maxHeight:180, overflowY:'auto', zIndex:10,
            boxShadow:'0 8px 24px rgba(0,0,0,0.4)'}}>
            {filtered.slice(0, 30).map(t=>(
              <button key={t} onMouseDown={e=>e.preventDefault()} onClick={()=>addExisting(t)}
                style={{display:'block', width:'100%', textAlign:'left', background:'none', border:'none',
                  color:'#f1f5f9', padding:'8px 12px', fontSize:14, cursor:'pointer'}}
                onMouseEnter={e=>e.currentTarget.style.background='#334155'}
                onMouseLeave={e=>e.currentTarget.style.background='none'}
              >{t}</button>
            ))}
            {q && !exactExists && (
              <button onMouseDown={e=>e.preventDefault()} onClick={addNew}
                style={{display:'block', width:'100%', textAlign:'left', background:'none', border:'none',
                  borderTop: filtered.length>0 ? '1px solid #334155' : 'none',
                  color:'#93c5fd', padding:'8px 12px', fontSize:14, cursor:'pointer'}}
              >＋ 「{query.trim()}」を新規作成</button>
            )}
            {filtered.length===0 && !q && (
              <div style={{padding:'8px 12px', fontSize:13, color:'#64748b'}}>候補なし</div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

// The actual edit form, with no modal chrome of its own — reused by
// EditFields (wraps it in a fixed-position modal, for the per-row ✎ button)
// and ItemQueuePanel (embeds it directly, alongside RegionAnnotator, in
// ItemQueueManager's mailbox-style bulk review panel, where "cancel" means
// skip-to-next rather than close-a-modal — see fieldsRef/onSituationChange/
// onDirtyChange/showOwnActions below, all added for that embedding).
export function ItemEditForm({ item, onClose, onSaved, closeLabel = 'キャンセル', initialSuggestion = null,
  fieldsRef = null, onSituationChange = null, onTitlesChange = null, onDirtyChange = null, onSuggestionApplied = null,
  showOwnActions = true, regionSlot = null, compactQueueLayout = false }){
  const [titleList, setTitleList] = useState(item.titles||[])
  const [charList,  setCharList]  = useState(item.characters||[])
  const [situation, setSituation] = useState((item.situation||'').toUpperCase())
  const [tags,      setTags]      = useState((item.tags||[]).join(', '))
  const [artist,    setArtist]    = useState(item.artist||'')
  const [loading,   setLoading]   = useState(false)

  const isSolo = (situation || '').trim().toUpperCase() === 'SOLO'

  // Re-sync form state when item props change so reopened editor or external updates always see fresh values
  useEffect(() => {
    setTitleList(item.titles || [])
    setCharList(item.characters || [])
    setSituation((item.situation || '').toUpperCase())
    setTags((item.tags || []).join(', '))
    setArtist(item.artist || '')
    setTitleMismatchWarning('')
  }, [item.id, item.situation, item.titles, item.characters, item.tags, item.artist])
  const [allTitles, setAllTitles] = useState([])
  const [allChars,  setAllChars]  = useState([])
  const [suggesting, setSuggesting] = useState(false)
  const [suggestError, setSuggestError] = useState('')
  // null = not tried yet. Otherwise {added, source, sampleSize} — `added`
  // specifically tracks whether anything was actually filled in, since a
  // "checked but found nothing to suggest" result (common for an artist
  // with no other tagged items yet) is a real, valid outcome and must not
  // be shown the same way as "suggestion applied" (see applySuggestion).
  const [suggestionResult, setSuggestionResult] = useState(null)
  // Low-confidence title options — offered as one-click picks, never
  // auto-applied like the rest of applySuggestion (see suggest_tags_view's
  // title_candidates: returned only when nothing was confident enough to
  // suggest outright, so guessing wrong here is a real risk worth avoiding).
  const [titleCandidates, setTitleCandidates] = useState([])
  // Off by default — the one network call in the suggestion pipeline
  // (Danbooru reverse lookup for a tagger-recognized character that
  // matches nothing in this app's own vocabulary yet) is opt-in.
  const [suggestExternal, setSuggestExternal] = useState(false)
  // Up to 3 ranked character candidates from the last suggestion response,
  // awaiting review — NOT auto-applied to charList (see applySuggestion's
  // own comment on why: an ensemble/cascade "match" can still be the wrong
  // person, and silently committing every candidate it returns was an
  // actual bug this replaced — see _suggest_for_item's own comment on
  // filtering unmatched tagger candidates). Each candidate carries
  // `contributors` (see _character_breakdown) so a human can tell whether
  // a wrong-looking suggestion traces back to the tagger's own
  // recognition, the Danbooru link table, or neither ever firing at all.
  const [charCandidates, setCharCandidates] = useState([])
  const [expandedCandidate, setExpandedCandidate] = useState(null)
  // Same shape/review-not-auto-apply treatment as charCandidates, now that
  // the backend returns titles with per-candidate score/contributors
  // instead of a bare string list that got silently auto-applied (see
  // applySuggestion — a title is no more guaranteed correct than a
  // character candidate is, and unlike characters, a title suggestion can
  // come from 'danbooru' — a live Danbooru reverse-lookup — which can name
  // a title that has never been used anywhere in this app before, so
  // blind auto-apply was actually riskier here, not less).
  const [titleSuggestions, setTitleSuggestions] = useState([])
  // Candidate lists show the top few and fold the rest behind a toggle: a
  // group shot or a multi-image post can legitimately name 4+ characters,
  // so the backend no longer cuts the list at 3 (see _suggest_for_item_ensemble).
  const COLLAPSED_CANDIDATES = 3
  const [showAllChars, setShowAllChars] = useState(false)
  const [showAllTitles, setShowAllTitles] = useState(false)
  const [expandedTitleCandidate, setExpandedTitleCandidate] = useState(null)
  const [titleMismatchWarning, setTitleMismatchWarning] = useState('')
  const [showManualCharsInRegion, setShowManualCharsInRegion] = useState(false)
  // Only offered once tagger_capabilities/ confirms the heavier 'timm'
  // backend is actually installed on this server (see requirements-timm.txt
  // — not every deployment opts into torch).
  const [suggestModel, setSuggestModel] = useState('canary')
  const [haveTimm, setHaveTimm] = useState(false)
  // This item's individual preview images (see ItemViewSet.previews), so
  // the user can pick a specific one to run inference on instead of always
  // the single largest image (suggest_tags_view's own default — see
  // _select_image_bytes). null = "let the server pick" (largest image).
  const [images, setImages] = useState([])
  const [selectedImageIndex, setSelectedImageIndex] = useState(null)
  const [copiedDesc, setCopiedDesc] = useState(false)

  const loadItemPreviews = useCallback((id) => {
    fetch(`/api/items/${id}/previews/`, { cache: 'no-store' })
      .then(r=>r.json()).then(d=>{
        if(Array.isArray(d)){
          setImages(d)
          setSelectedImageIndex(prev => (prev !== null && d.some(img => img.index === prev)) ? prev : null)
        }
      }).catch(()=>{})
  }, [])

  useEffect(()=>{
    fetch('/api/items/all_titles/')
      .then(r=>r.json()).then(d=>{ if(Array.isArray(d)) setAllTitles(d) }).catch(()=>{})
    fetch('/api/items/all_characters/')
      .then(r=>r.json()).then(d=>{ if(Array.isArray(d)) setAllChars(d) }).catch(()=>{})
    fetch('/api/items/tagger_capabilities/')
      .then(r=>r.json()).then(d=>setHaveTimm(!!d.have_timm)).catch(()=>{})
  }, [])

  useEffect(()=>{
    loadItemPreviews(item.id)
  }, [item.id, item.preview_count, item.first_preview_id, loadItemPreviews])

  useEffect(()=>{
    function onPreviewUpdated(ev){
      if(ev && ev.detail && ev.detail.id === item.id){
        loadItemPreviews(item.id)
      }
    }
    window.addEventListener('item-preview-updated', onPreviewUpdated)
    return () => window.removeEventListener('item-preview-updated', onPreviewUpdated)
  }, [item.id, loadItemPreviews])

  // Publishes the live (unsaved) situation value up to an embedding parent
  // (ItemQueuePanel) so it can decide whether to show the region-labeling
  // section in real time, without waiting for a save — see this component's
  // own onSituationChange prop.
  const lastNotifiedSitRef = useRef(situation)
  useEffect(()=>{
    if(onSituationChange && lastNotifiedSitRef.current !== situation){
      lastNotifiedSitRef.current = situation
      onSituationChange(situation)
    }
  }, [situation, onSituationChange])

  // Same idea, for the live (unsaved) title list — lets an embedding parent
  // hand it straight to RegionAnnotator so its own character-suggestion
  // popover can scope to whichever title(s) are being typed right now,
  // instead of only the item's last-saved titles (see RegionAnnotator's own
  // `titles` prop / effectiveTitles).
  useEffect(()=>{
    if(onTitlesChange) onTitlesChange(titleList)
  }, [titleList, onTitlesChange])

  // Sticky-true dirty notification, mirroring RegionAnnotator's own
  // onDirtyChange contract exactly (see that component) so ItemQueuePanel
  // can combine both into one "has unsaved changes" flag. Skips the very
  // first commit (mount) so simply opening an item doesn't itself count as
  // a change — a subsequent state update (manual edit OR an auto-applied AI
  // suggestion, see applySuggestion) does.
  const skipFirstDirtyRef = useRef(true)
  useEffect(()=>{
    if(skipFirstDirtyRef.current){ skipFirstDirtyRef.current = false; return }
    if(onDirtyChange) onDirtyChange(true)
  }, [titleList, charList, situation, tags, artist, onDirtyChange])

  // Publishes the exact payload save() would send, for ItemQueuePanel's own
  // combined save orchestration to read at save time only — a plain mutable
  // ref, not forwardRef/useImperativeHandle (this codebase's own established
  // idiom for this — see RegionAnnotator's boxesRef for the same pattern).
  useEffect(()=>{
    if(!fieldsRef) return
    fieldsRef.current = {
      getPayload: () => ({
        titles: titleList,
        characters: charList,
        situation,
        tags: tags.trim()==='' ? [] : parseList(tags),
        artist: artist.trim(),
      }),
      syncRegionCharacters: (regionChars) => {
        if (Array.isArray(regionChars) && regionChars.length > 0) {
          setCharList(prev => {
            if (prev.length === regionChars.length && prev.every((c, i) => c === regionChars[i])) {
              return prev
            }
            return regionChars
          })
        }
      },
    }
  })

  function parseList(str){
    if(str == null) return []
    return String(str).split(',').map(s=>s.trim()).filter(s=>s.length>0)
  }

  // Merges a tagger result (characters/tags/situation_hint) into the form as
  // plain suggestions — nothing here is saved until the user hits 保存, and
  // every field stays fully editable/removable afterwards (see TagField /
  // CharacterPicker chip UI). Shared by the manual "AIで提案" button and by
  // a bulk-suggested result handed down via `initialSuggestion` (see the
  // effect below) so both paths behave identically.
  function applySuggestion(j){
    let added = false

    // Titles: the ensemble backend (suggest_tags_view's default) now returns `titles`, the same {name, score, contributors} shape as
    // `characters` — reviewed and picked by the user below, never auto-
    // applied. The older cascade path (opt-out fallback, `use_ensemble:
    // false`) has no such per-candidate breakdown and still returns the
    // old `suggested_titles` bare-string-list shape instead, which keeps
    // its original auto-apply behavior for backward compatibility.
    if(Array.isArray(j.titles)){
      setTitleSuggestions(j.titles)
      setExpandedTitleCandidate(null)
      if(j.titles.length > 0){
        added = true
        setTitleList(prev => prev.length > 0 ? prev : [j.titles[0].name])
      }
    } else {
      setTitleSuggestions([])
      setTitleList(prev => {
        const toAdd = (j.suggested_titles || []).filter(t => !prev.includes(t))
        if(toAdd.length === 0) return prev
        added = true
        return [...prev, ...toAdd]
      })
    }
    // Characters are NOT auto-applied — up to 3 ranked candidates are
    // surfaced for review instead (see charCandidates' own comment). A
    // "matched" candidate can still be the wrong person (a tagger
    // misidentification, or a Danbooru link pointing at the wrong tag),
    // so silently committing every candidate returned was an actual bug
    // this replaced, not just an interaction-design choice.
    const newCandidates = j.characters || []
    if(newCandidates.length > 0) added = true
    setCharCandidates(newCandidates)
    setExpandedCandidate(null)

    // For non-SOLO (or any detector result with proposed bounding box regions),
    // characters directly assigned to proposed regions ARE the detected identities.
    // Sync them into charList so the character list reflects the detected regions.
    if(Array.isArray(j.proposed_regions) && j.proposed_regions.length > 0){
      const proposedChars = [...new Set(j.proposed_regions.flatMap(r => r.characters || []))]
        .map(c => (c || '').trim()).filter(Boolean)
      if(proposedChars.length > 0){
        setCharList(prev => [...new Set([...prev, ...proposedChars])])
        added = true
      }
    }
    setTags(prev => {
      const existing = parseList(prev)
      const toAdd = (j.tags || []).map(t => t.name).filter(n => !existing.includes(n))
      if(toAdd.length === 0) return prev
      added = true
      return [...existing, ...toAdd].join(', ')
    })
    setSituation(prev => {
      if(!j.situation_hint || prev) return prev
      added = true
      return j.situation_hint
    })

    const lowTitleCands = j.title_candidates || []
    setTitleCandidates(lowTitleCands)
    if((!Array.isArray(j.titles) || j.titles.length === 0) && (!Array.isArray(j.suggested_titles) || j.suggested_titles.length === 0) && lowTitleCands.length > 0){
      setTitleList(prev => prev.length > 0 ? prev : [lowTitleCands[0]])
      added = true
    }

    // j.image_index: which PreviewImage the tagger actually ran on (null
    // when there was no image to infer from, e.g. tags-only result from
    // hashtags/DB history). Surfaced in the UI so it's never ambiguous
    // which image a suggestion is based on — see _select_image_bytes.
    setSuggestionResult({ added, source: j.source || null, sampleSize: j.sample_size ?? null, imageIndex: j.image_index ?? null, imagesAnalyzed: j.images_analyzed ?? null })
    setTitleMismatchWarning(
      j.title_character_mismatch
        ? (j.title_character_mismatch_detail || '提案タイトルとキャラの所属グループが一致していません')
        : ''
    )
    if(onSuggestionApplied) onSuggestionApplied(j)
  }

  function acceptTitleCandidate(t){
    setTitleList(prev => prev.includes(t) ? prev : [...prev, t])
    setTitleCandidates(prev => prev.filter(x => x !== t))
  }

  // Toggle, not one-way accept, mirroring toggleCharCandidate — a title
  // candidate stays visible with its contributor breakdown after being
  // added (an item can legitimately have more than one title, e.g. a
  // crossover), and can be removed again if it turns out wrong.
  function toggleTitleCandidate(name){
    setTitleList(prev => prev.includes(name) ? prev.filter(t => t !== name) : [...prev, name])
  }

  // Toggle (not one-way accept): a candidate stays visible with its
  // diagnostic breakdown after being added, in case its contributors are
  // still worth checking, or the user changes their mind — unlike
  // acceptTitleCandidate, which removes the option once taken (titles have
  // no per-candidate diagnostics to keep referring back to).
  function toggleCharCandidate(name){
    setCharList(prev => prev.includes(name) ? prev.filter(c => c !== name) : [...prev, name])
  }

  const SOURCE_LABELS = {
    hashtag: 'ハッシュタグ', hashtag_partial: 'ハッシュタグ(部分一致)', artist_history: '作家履歴(強)', artist_history_weak: '作家履歴(弱)',
    tag_similarity: 'タグ類似度(強)', tag_similarity_weak: 'タグ類似度(弱)',
    tagger: 'タガー直接認識', tagger_group: 'タガー+キャラグループ', classifier: '独自分類器', danbooru: 'Danbooru照合',
    oc_heuristic: 'オリジナル創作(推定)',
    // キャラ⇔タイトルの相互作用 — 提案中のキャラのスコアからタイトルを、
    // (その結果を踏まえた)タイトルのスコアからキャラを、互いに後押しする
    // (see backend item/views.py's _cross_boost_title_candidates/_cross_
    // boost_character_candidates)。
    character_group: 'キャラ推論から連動', title_group: 'タイトル推論から連動',
    // 投稿文(description)を英訳してDanbooruで検索し、ヒットしたタグを
    // キャラ/タイトルのリンク表で本アプリの表記に変換したもの
    // (see backend item/danbooru_lookup.py's match_description_to_danbooru)。
    danbooru_description: '投稿文の英訳+Danbooru照合',
  }
  const MATCH_METHOD_LABELS = { direct: '既存表記と直接一致', danbooru_link: 'Danbooruリンク経由で翻訳' }

  // "この画像/投稿を直接見て判断した"わけではなく、"他のアイテムから類推した"
  // ソース — 単独だと誤りやすいので、候補カード上に常時マーカーを出す(展開しな
  // いと見えない根拠パネルとは別に)。hashtag/tagger/classifier/danbooru は
  // このアイテム自身の内容(投稿文・画像)を直接見ているので対象外。
  // character_group/title_group も同様 — このアイテム自身のもう一方の
  // フィールド(キャラ⇔タイトル)から間接的に推論された値であり、画像/投稿を
  // 直接見た結果ではない。
  const LOW_PRIORITY_SOURCES = new Set([
    'artist_history', 'artist_history_weak', 'tag_similarity', 'tag_similarity_weak',
    'character_group', 'title_group',
  ])

  function candidateSourceTier(contributors){
    if(!contributors || contributors.length === 0) return null
    const sources = new Set(contributors.map(ct => ct.source))
    const hasLow = [...sources].some(s => LOW_PRIORITY_SOURCES.has(s))
    if(!hasLow) return null
    const hasNormal = [...sources].some(s => !LOW_PRIORITY_SOURCES.has(s))
    return hasNormal ? 'mixed' : 'low_only'
  }

  function formatContributorsBrief(contributors){
    if(!Array.isArray(contributors) || contributors.length === 0) return ''
    const seen = new Set()
    const parts = []
    for(const ct of contributors){
      const label = SOURCE_LABELS[ct.source] || ct.source
      if(seen.has(label)) continue
      seen.add(label)
      const pct = ct.confidence != null && ct.confidence < 1 ? ` ${Math.round(ct.confidence * 100)}%` : ''
      parts.push(`${label}${pct}`)
    }
    return parts.join(' / ')
  }

  function formatContributorsTooltip(c){
    const lines = [`score: ${c.score}`]
    if(Array.isArray(c.contributors)){
      for(const ct of c.contributors){
        const label = SOURCE_LABELS[ct.source] || ct.source
        const conf = ct.confidence != null ? ` (${Math.round(ct.confidence * 100)}%)` : ''
        const raw = ct.raw_name ? ` [${ct.raw_name}]` : ''
        const imgs = ct.images_with != null && ct.images_total > 1 ? ` (${ct.images_with}/${ct.images_total}枚)` : ''
        lines.push(`・${label}${conf}${raw}${imgs}`)
      }
    }
    return lines.join('\n')
  }

  // If ItemQueueManager already ran (or finishes running while this item is open)
  // bulk suggestion for this item, apply it immediately instead of requiring a re-select.
  const lastAppliedSuggestionRef = useRef(null)
  useEffect(()=>{
    if(initialSuggestion && initialSuggestion !== lastAppliedSuggestionRef.current){
      lastAppliedSuggestionRef.current = initialSuggestion
      applySuggestion(initialSuggestion)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialSuggestion])

  async function runSuggest(){
    if(suggestModel === 'canary' && !window.confirm('最新モデルは初回選択時にサーバー側で大きいモデル(約1.3GB)をダウンロードします。時間がかかる場合があります。続行しますか？')) return
    setSuggesting(true)
    setSuggestError('')
    try{
      const resp = await fetch(`/api/items/${item.id}/suggest_tags/`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          external: suggestExternal,
          model: suggestModel === 'canary' ? 'timm' : 'default',
          image_index: selectedImageIndex,
          sam_variant: (() => { try { return localStorage.getItem('fv_sam2_variant') || 'anime_ins' } catch { return 'anime_ins' } })(),
        }),
      })
      const j = await resp.json().catch(()=>({}))
      if(!resp.ok){ setSuggestError(j.detail || `提案の取得に失敗しました (${resp.status})`); return }
      applySuggestion(j)
    }catch(e){
      setSuggestError('提案の取得に失敗しました: ' + (e && e.message ? e.message : String(e)))
    }finally{
      setSuggesting(false)
    }
  }

  async function save(){
    const payload = {
      titles: titleList,
      characters: charList,
      situation,
      tags: tags.trim()===''? [] : parseList(tags),
      artist: artist.trim(),
    }
    setLoading(true)
    try{
      const j = await saveItemFields(item.id, payload)
      setLoading(false)
      if (j && j.item) {
        Object.assign(item, j.item)
      }
      // What the save did about character groups: the automatic-filing
      // notices, or -- when the item's titles lead to more than one possible
      // group -- a question for the person (see lib/groupChoice.jsx and
      // item/character_groups.py).
      await handleGroupingResponse(item.id, j)
      if(onDirtyChange) onDirtyChange(false)
      if(onSaved) onSaved(j.item)
    }catch(e){
      setLoading(false)
      alert('Save failed: ' + e.message)
    }
  }

  const [customSits, setCustomSits] = useState(() => getAllSituations([item]))
  const [showAddSituation, setShowAddSituation] = useState(false)
  const [newSituationInput, setNewSituationInput] = useState('')

  function handleAddSituation(){
    const val = (newSituationInput || '').trim().toUpperCase()
    if(!val) return
    saveCustomSituation(val)
    setCustomSits(getAllSituations([item, { situation: val }]))
    setSituation(val)
    setNewSituationInput('')
    setShowAddSituation(false)
  }

  const situationsList = [
    { value:'', label:'— 未設定 —' },
    ...customSits.map(s => ({ value: s, label: s }))
  ]

  if (compactQueueLayout) {
    const selectedImgObj = selectedImageIndex !== null
      ? images.find(img => img.index === selectedImageIndex)
      : images[0]
    const activePreviewUrl = selectedImgObj && selectedImgObj.id != null
      ? `/api/items/${item.id}/preview/?id=${selectedImgObj.id}`
      : (selectedImageIndex !== null
        ? `/api/items/${item.id}/preview/?index=${selectedImageIndex}`
        : (item.first_preview_id != null
          ? `/api/items/${item.id}/preview/?id=${item.first_preview_id}`
          : `/api/items/${item.id}/preview/`))

    return (
      <div style={{ display: 'flex', flexDirection: 'column', flex: '1 1 auto', minHeight: 0 }}>
        {/* 1行目: 画像(推論用画像一覧埋め込み + 別ページリンク) | 本文 | 個別提案開始 */}
        <div style={{ display: 'grid', gridTemplateColumns: 'auto 1fr auto', gap: 8, marginBottom: 8, alignItems: 'stretch', flexShrink: 0 }}>
          <div style={{ background: '#0f172a', borderRadius: 6, padding: 6, display: 'flex', flexDirection: 'column', gap: 4, maxWidth: 260 }}>
            <div style={{ display: 'flex', alignItems: 'flex-start', gap: 6 }}>
              <a
                href={`/?image_viewer=1&src=${encodeURIComponent(activePreviewUrl)}`}
                target="_blank"
                rel="noreferrer"
                title="新しいタブで画像を開く（カラー検出付き）"
                style={{ display: 'block', flexShrink: 0, borderRadius: 4, overflow: 'hidden', lineHeight: 0 }}
              >
                <img
                  src={activePreviewUrl}
                  alt=""
                  style={{ width: 72, height: 72, objectFit: 'cover', borderRadius: 4, background: '#1e293b', display: 'block', cursor: 'pointer' }}
                />
              </a>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>
                <span style={{ color: '#f8fafc', fontWeight: 700, fontSize: 12 }}>#{item.id}</span>
                {item.link && (
                  <a
                    className="link-text"
                    href={item.link}
                    target="_blank"
                    rel="noreferrer"
                    title="元リンクを開く(実際の画像を確認)"
                    style={{
                      display: 'inline-flex', alignItems: 'center', gap: 4, padding: '3px 6px',
                      borderRadius: 4, background: 'rgba(255,255,255,0.06)', border: '1px solid rgba(255,255,255,0.12)',
                      color: '#94a3b8', fontSize: 11, textDecoration: 'none',
                    }}
                  >
                    {(() => {
                      const platform = getPlatformIcon(item.link)
                      return platform ? <img src={platform.icon} alt={platform.label} style={{ width: 13, height: 13, borderRadius: 2 }} /> : null
                    })()}
                    <span>↗</span>
                  </a>
                )}
              </div>
            </div>
            {images.length > 1 && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 3, maxWidth: 248, maxHeight: 62, overflowY: 'auto' }} title="推論に使う画像を選択">
                <button
                  type="button"
                  onClick={() => setSelectedImageIndex(null)}
                  title="自動選択(最大サイズの画像)"
                  style={{
                    height: 28, padding: '0 5px', borderRadius: 4, cursor: 'pointer', fontSize: 10,
                    background: '#1e293b', color: '#cbd5e1',
                    border: selectedImageIndex === null ? '2px solid #3b82f6' : '1px solid #334155',
                  }}
                >自動</button>
                {images.map(img => (
                  <button
                    key={img.id ?? img.index}
                    type="button"
                    onClick={() => setSelectedImageIndex(img.index)}
                    title={`${img.index + 1}枚目で推論する`}
                    style={{
                      width: 28, height: 28, borderRadius: 4, padding: 0, cursor: 'pointer', overflow: 'hidden', position: 'relative',
                      border: selectedImageIndex === img.index ? '2px solid #3b82f6' : '1px solid #334155',
                    }}
                  >
                    <img src={img.id != null ? `/api/items/${item.id}/preview/?id=${img.id}` : `/api/items/${item.id}/preview/?index=${img.index}`} alt={`${img.index + 1}`}
                      style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }} />
                    <span style={{ position: 'absolute', right: 1, bottom: 0, fontSize: 9, color: '#fff', background: 'rgba(0,0,0,0.65)', padding: '0 2px', borderRadius: 2 }}>{img.index + 1}</span>
                  </button>
                ))}
              </div>
            )}
          </div>

          <div style={{ background: '#0f172a', borderRadius: 6, padding: '6px 8px', maxHeight: 112, overflowY: 'auto', minWidth: 0 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 3 }}>
              <span style={{ fontSize: 10, fontWeight: 600, color: '#94a3b8', letterSpacing: '0.06em' }}>本文</span>
              {item.description && (
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    if (navigator.clipboard && navigator.clipboard.writeText) {
                      navigator.clipboard.writeText(item.description)
                    }
                    setCopiedDesc(true)
                    setTimeout(() => setCopiedDesc(false), 1500)
                  }}
                  style={{ padding: '1px 6px', fontSize: 10, background: 'rgba(255,255,255,0.08)', color: copiedDesc ? '#4ade80' : '#94a3b8' }}
                >
                  {copiedDesc ? 'コピー完了' : 'コピー'}
                </button>
              )}
            </div>
            {item.description ? (
              <div style={{ fontSize: 12, color: '#cbd5e1', whiteSpace: 'pre-wrap', wordBreak: 'break-word', userSelect: 'text', lineHeight: 1.4 }}>
                <HighlightedText text={item.description} />
              </div>
            ) : (
              <div style={{ fontSize: 11, color: '#64748b', fontStyle: 'italic' }}>本文情報なし</div>
            )}
          </div>

          <div style={{ background: '#0f172a', borderRadius: 6, padding: '6px 8px', display: 'flex', flexDirection: 'column', gap: 4, justifyContent: 'center', minWidth: 165, maxWidth: 220 }}>
            <button type="button" className="btn" onClick={runSuggest} disabled={suggesting}
              style={{ fontSize: 12, background: '#2563eb', color: '#fff', padding: '5px 10px', fontWeight: 600 }}>
              {suggesting ? '解析中…' : '🏷 個別提案開始'}
            </button>
            <label style={{ fontSize: 10, color: '#94a3b8', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 4 }}>
              <input type="checkbox" checked={suggestExternal} onChange={e => setSuggestExternal(e.target.checked)} disabled={suggesting} style={{ margin: 0 }} />
              Danbooru照合
            </label>
            {haveTimm && (
              <select value={suggestModel} onChange={e => setSuggestModel(e.target.value)} disabled={suggesting} style={{ fontSize: 11 }}>
                <option value="default">標準モデル</option>
                <option value="canary">最新モデル(重い)</option>
              </select>
            )}
            {suggestError && <div style={{ fontSize: 10, color: '#f87171' }}>{suggestError}</div>}
            {!suggestError && suggestionResult && (
              <div style={{ fontSize: 10, color: suggestionResult.added ? '#86efac' : '#f59e0b' }}>
                {suggestionResult.added ? '提案を反映済み' : '提案候補なし'}
              </div>
            )}
          </div>
        </div>

        {/* 2行目: 左=TITLE + 大きめの候補TITLE | 右=ARTIST / SITUATION / TAGS を縦3等分 */}
        <div style={{ display: 'grid', gridTemplateColumns: '1.15fr 1fr', gap: 8, marginBottom: 8, alignItems: 'stretch', flexShrink: 0 }}>
          <div style={{ background: '#0f172a', borderRadius: 6, padding: '8px 10px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 4, flexWrap: 'wrap' }}>
                <label style={{ color: '#94a3b8', fontSize: 10, fontWeight: 600, letterSpacing: '0.06em', display: 'block' }}>TITLE ★</label>
                {titleMismatchWarning && (
                  <span
                    title={titleMismatchWarning}
                    style={{
                      fontSize: 10,
                      fontWeight: 700,
                      padding: '1px 6px',
                      borderRadius: 4,
                      background: 'rgba(245, 158, 11, 0.2)',
                      border: '1px solid #f59e0b',
                      color: '#fde68a',
                      cursor: 'help',
                    }}
                  >
                    ⚠️ キャラと別グループ
                  </span>
                )}
              </div>
              <TagField
                label=""
                hint=""
                list={titleList} setList={setTitleList}
                allOptions={allTitles} setAllOptions={setAllTitles}
                selectPlaceholder="タイトル検索/入力"
              />
            </div>
            {(titleSuggestions.length > 0 || titleCandidates.length > 0) && (
              <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 4 }}>
                <div style={{ fontSize: 10, color: '#94a3b8', fontWeight: 600, letterSpacing: '0.04em' }}>
                  候補TITLE（クリックで選択/解除）
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignContent: 'flex-start' }}>
                  {(showAllTitles ? titleSuggestions : titleSuggestions.slice(0, 6)).map(t => {
                    const isAdded = titleList.includes(t.name)
                    return (
                      <button key={t.name} type="button" onClick={() => toggleTitleCandidate(t.name)}
                        style={{
                          fontSize: 12,
                          fontWeight: isAdded ? 700 : 500,
                          padding: '6px 12px',
                          borderRadius: 6,
                          border: isAdded ? '1px solid #22c55e' : (t.group_mismatch ? '1px solid #f59e0b' : '1px solid #475569'),
                          cursor: 'pointer',
                          background: isAdded ? '#166534' : (t.group_mismatch ? 'rgba(120, 53, 15, 0.45)' : '#1e293b'),
                          color: '#f1f5f9',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 6,
                        }}
                        title={t.group_mismatch ? `⚠️ 提案キャラの所属グループと一致しません (score ${t.score})` : `score ${t.score}`}
                      >
                        <span>{isAdded ? '✓' : '＋'} {t.group_mismatch ? '⚠️ ' : ''}{t.name}</span>
                        <span style={{ fontSize: 10, opacity: 0.75 }}>{t.score}</span>
                      </button>
                    )
                  })}
                  {titleSuggestions.length > 6 && (
                    <button type="button" className="btn" onClick={() => setShowAllTitles(v => !v)} style={{ fontSize: 11, padding: '4px 8px' }}>
                      {showAllTitles ? '▲ 閉じる' : `+${titleSuggestions.length - 6}件`}
                    </button>
                  )}
                  {titleSuggestions.length === 0 && titleCandidates.slice(0, 6).map(t => {
                    const isAdded = titleList.includes(t)
                    return (
                      <button key={t} type="button" onClick={() => toggleTitleCandidate(t)}
                        style={{
                          fontSize: 12,
                          fontWeight: isAdded ? 700 : 500,
                          padding: '6px 12px',
                          borderRadius: 6,
                          border: isAdded ? '1px solid #22c55e' : '1px solid #92400e',
                          cursor: 'pointer',
                          background: isAdded ? '#166534' : '#78350f',
                          color: '#fef3c7',
                        }}
                      >
                        {isAdded ? '✓ ' : '＋ '}{t}
                      </button>
                    )
                  })}
                </div>
              </div>
            )}
          </div>

          <div style={{ display: 'grid', gridTemplateRows: 'repeat(3, minmax(0, 1fr))', gap: 6, minWidth: 0 }}>
            <div style={{ background: '#0f172a', borderRadius: 6, padding: '5px 8px', minWidth: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
              <label style={{ color: '#94a3b8', fontSize: 10, fontWeight: 600, letterSpacing: '0.06em', width: 64, flexShrink: 0 }}>ARTIST</label>
              <input
                style={{ flex: 1, minWidth: 0, background: '#1e293b', color: '#f1f5f9', border: '1px solid #334155', borderRadius: 4, padding: '4px 8px', fontSize: 12, boxSizing: 'border-box' }}
                value={artist} onChange={e => setArtist(e.target.value)}
                placeholder="作者名 / ID"
              />
            </div>

            <div style={{ background: '#0f172a', borderRadius: 6, padding: '5px 8px', minWidth: 0, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <label style={{ color: '#94a3b8', fontSize: 10, fontWeight: 600, letterSpacing: '0.06em', width: 64, flexShrink: 0 }}>SITUATION</label>
              <div style={{ display: 'flex', gap: 3, flexWrap: 'wrap', alignItems: 'center', flex: 1, minWidth: 0 }}>
                {situationsList.map(s => (
                  <button key={s.value} type="button" onClick={() => setSituation(prev => prev === s.value ? '' : s.value)}
                    style={getSituationButtonStyle(s.value, situation === s.value, true)}
                  >{s.label || '—'}</button>
                ))}
                {!showAddSituation && (
                  <button type="button" onClick={() => setShowAddSituation(true)}
                    style={{ padding: '2px 6px', borderRadius: 4, border: '1px dashed #475569', cursor: 'pointer', fontSize: 10, background: 'transparent', color: '#94a3b8' }}
                  >＋</button>
                )}
                {showAddSituation && (
                  <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                    <input type="text" placeholder="新規" value={newSituationInput} onChange={e => setNewSituationInput(e.target.value)}
                      onKeyDown={e => { if (e.key === 'Enter') handleAddSituation() }}
                      style={{ background: '#1e293b', color: '#f1f5f9', border: '1px solid #334155', borderRadius: 4, padding: '3px 6px', fontSize: 11, width: 80 }}
                      autoFocus
                    />
                    <button type="button" className="btn" onClick={handleAddSituation} style={{ fontSize: 10, padding: '2px 6px' }}>追加</button>
                    <button type="button" className="btn" onClick={() => { setShowAddSituation(false); setNewSituationInput('') }} style={{ fontSize: 10, padding: '2px 6px' }}>×</button>
                  </div>
                )}
              </div>
            </div>

            <div style={{ background: '#0f172a', borderRadius: 6, padding: '5px 8px', minWidth: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
              <label style={{ color: '#94a3b8', fontSize: 10, fontWeight: 600, letterSpacing: '0.06em', width: 64, flexShrink: 0 }}>TAGS</label>
              <input
                style={{ flex: 1, minWidth: 0, background: '#1e293b', color: '#f1f5f9', border: '1px solid #334155', borderRadius: 4, padding: '4px 8px', fontSize: 12, boxSizing: 'border-box' }}
                value={tags} onChange={e => setTags(e.target.value)}
                placeholder="tag1, tag2, tag3"
              />
            </div>
          </div>
        </div>

        {/* 3行目: 領域 (SOLO以外: スクロール禁止・1画面に自動フィット) または キャラ (SOLOのみ) */}
        <div style={!isSolo
          ? { flex: '1 1 0', minHeight: 0, overflow: 'hidden', display: 'flex', flexDirection: 'column' }
          : { flex: '1 1 auto', minHeight: 0, overflowY: 'auto', paddingRight: 2 }
        }>
          {regionSlot}

          {!isSolo ? (
            <div style={{ marginTop: 4, flexShrink: 0 }}>
              {charCandidates.length > 0 && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 6, alignItems: 'center' }}>
                  <span style={{ fontSize: 10, color: '#94a3b8', fontWeight: 600 }}>提案キャラ根拠:</span>
                  {(showAllChars ? charCandidates : charCandidates.slice(0, COLLAPSED_CANDIDATES)).map(c => {
                    const isAdded = charList.includes(c.name)
                    const brief = formatContributorsBrief(c.contributors)
                    return (
                      <button key={c.name} type="button" onClick={() => toggleCharCandidate(c.name)}
                        style={{
                          fontSize: 11, padding: '3px 8px', borderRadius: 4, border: 'none', cursor: 'pointer',
                          background: isAdded ? '#166534' : '#334155', color: '#f1f5f9',
                          display: 'inline-flex', alignItems: 'center', gap: 5,
                        }}
                        title={formatContributorsTooltip(c)}
                      >
                        <span>{isAdded ? '✓ ' : '＋ '}{c.name}</span>
                        <span style={{ fontSize: 10, opacity: 0.75 }}>({c.score})</span>
                        {brief && (
                          <span style={{ fontSize: 10, color: '#93c5fd', background: 'rgba(15,23,42,0.55)', padding: '1px 5px', borderRadius: 3 }}>
                            {brief}
                          </span>
                        )}
                      </button>
                    )
                  })}
                  {charCandidates.length > COLLAPSED_CANDIDATES && (
                    <button type="button" className="btn" onClick={() => setShowAllChars(v => !v)} style={{ fontSize: 10, padding: '2px 7px' }}>
                      {showAllChars ? '▲' : `+${charCandidates.length - COLLAPSED_CANDIDATES}件`}
                    </button>
                  )}
                </div>
              )}
              <button
                type="button"
                className="btn"
                style={{ fontSize: 11, padding: '3px 8px' }}
                onClick={() => setShowManualCharsInRegion(v => !v)}
              >
                {showManualCharsInRegion ? '▼ キャラ手動選択・グループ一覧を隠す' : `▶ キャラ手動選択・グループ一覧を表示 (${charList.length}名選択中)`}
              </button>
              {showManualCharsInRegion && (
                <div style={{ marginTop: 6, background: '#0f172a', borderRadius: 6, padding: 8 }}>
                  <CharacterPicker charList={charList} setCharList={setCharList} allChars={allChars} titles={titleList} defaultGroupsVisible={false} />
                </div>
              )}
            </div>
          ) : (
            <div style={{ background: '#0f172a', borderRadius: 6, padding: '8px 10px' }}>
              <label style={{ color: '#94a3b8', fontSize: 11, fontWeight: 600, letterSpacing: '0.06em', display: 'block', marginBottom: 6 }}>
                キャラ (SOLOのみ)
              </label>
              {charCandidates.length > 0 && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
                  {(showAllChars ? charCandidates : charCandidates.slice(0, COLLAPSED_CANDIDATES)).map(c => {
                    const isAdded = charList.includes(c.name)
                    const brief = formatContributorsBrief(c.contributors)
                    return (
                      <button key={c.name} type="button" onClick={() => toggleCharCandidate(c.name)}
                        style={{
                          fontSize: 12, padding: '4px 10px', borderRadius: 4, border: 'none', cursor: 'pointer',
                          background: isAdded ? '#166534' : '#334155', color: '#f1f5f9',
                          display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap',
                        }}
                        title={formatContributorsTooltip(c)}
                      >
                        <span>{isAdded ? '✓ ' : '＋ '}{c.name}</span>
                        <span style={{ fontSize: 10, opacity: 0.75 }}>({c.score})</span>
                        {brief && (
                          <span style={{ fontSize: 10, color: '#93c5fd', background: 'rgba(15,23,42,0.55)', padding: '1px 5px', borderRadius: 3 }}>
                            {brief}
                          </span>
                        )}
                      </button>
                    )
                  })}
                  {charCandidates.length > COLLAPSED_CANDIDATES && (
                    <button type="button" className="btn" onClick={() => setShowAllChars(v => !v)} style={{ fontSize: 11, padding: '3px 8px' }}>
                      {showAllChars ? '▲' : `+${charCandidates.length - COLLAPSED_CANDIDATES}件`}
                    </button>
                  )}
                </div>
              )}
              <CharacterPicker charList={charList} setCharList={setCharList} allChars={allChars} titles={titleList} defaultGroupsVisible={false} />
            </div>
          )}
        </div>
      </div>
    )
  }

  return (
    <div>
      <div style={{display:'flex', justifyContent:'space-between', alignItems:'center', marginBottom:20}}>
        <span style={{color:'#f8fafc', fontWeight:700, fontSize:16}}>Edit #{item.id}</span>
        <button className="btn" style={{padding:'4px 10px'}} onClick={onClose}>✕</button>
      </div>

      {/* キャラを記入する前に実際の画像を確認できるように — 元リンクを
          開く(新しいタブ、このフォームは閉じない)か、この画像自体を新しい
          タブで開く。編集キューを閉じずに済むので、いちいち別ウィンドウを
          開き直す必要がない(このフォームの入力内容もそのまま残る)。 */}
      {(() => {
        const selectedImgObj = selectedImageIndex !== null
          ? images.find(img => img.index === selectedImageIndex)
          : images[0]
        const activePreviewUrl = selectedImgObj && selectedImgObj.id != null
          ? `/api/items/${item.id}/preview/?id=${selectedImgObj.id}`
          : (selectedImageIndex !== null
            ? `/api/items/${item.id}/preview/?index=${selectedImageIndex}`
            : (item.first_preview_id != null
              ? `/api/items/${item.id}/preview/?id=${item.first_preview_id}`
              : `/api/items/${item.id}/preview/`))
        return (
          <div style={{...SECTION.wrap, background:'#0f172a', display:'flex', alignItems:'center', gap:16, flexWrap:'wrap'}}>
            <a
              href={`/?image_viewer=1&src=${encodeURIComponent(activePreviewUrl)}`}
              target="_blank"
              rel="noreferrer"
              title="新しいタブで画像を開く（カラー検出付き）"
              style={{
                display: 'block',
                flexShrink: 0,
                borderRadius: 6,
                overflow: 'hidden',
                lineHeight: 0,
                transition: 'opacity 0.15s ease',
              }}
              onMouseEnter={e => { e.currentTarget.style.opacity = '0.85' }}
              onMouseLeave={e => { e.currentTarget.style.opacity = '1' }}
            >
              <img
                src={activePreviewUrl}
                alt=""
                style={{width:120, height:120, objectFit:'cover', borderRadius:6, background:'#1e293b', display:'block', cursor:'pointer'}}
              />
            </a>
            {item.link && (
              <div style={{display:'flex', alignItems:'center'}}>
                <a
                  className="link-text"
                  href={item.link}
                  target="_blank"
                  rel="noreferrer"
                  title="元リンクを開く(実際の画像を確認)"
                  aria-label="元リンクを開く(実際の画像を確認)"
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                    padding: '8px 10px',
                    borderRadius: 6,
                    background: 'rgba(255,255,255,0.06)',
                    border: '1px solid rgba(255,255,255,0.12)',
                    color: '#94a3b8',
                    cursor: 'pointer',
                    transition: 'all 0.15s ease',
                  }}
                  onMouseEnter={e => {
                    e.currentTarget.style.background = 'rgba(255,255,255,0.12)'
                    e.currentTarget.style.color = '#f1f5f9'
                  }}
                  onMouseLeave={e => {
                    e.currentTarget.style.background = 'rgba(255,255,255,0.06)'
                    e.currentTarget.style.color = '#94a3b8'
                  }}
                >
                  {(() => {
                    const platform = getPlatformIcon(item.link)
                    return platform ? <img src={platform.icon} alt={platform.label} style={{width:16, height:16, borderRadius:3, display:'block'}} /> : null
                  })()}
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{display:'block'}}>
                    <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
                    <polyline points="15 3 21 3 21 9" />
                    <line x1="10" y1="14" x2="21" y2="3" />
                  </svg>
                </a>
              </div>
            )}
          </div>
        )
      })()}

      <div style={{...SECTION.wrap, background:'#0f172a'}}>
        <div style={{display:'flex', justifyContent:'space-between', alignItems:'center', marginBottom:6}}>
          <label style={{...SECTION.label, marginBottom:0}}>
            取得した本文(確認用) <span style={{fontWeight:400, textTransform:'none', fontSize:11}}>— ハッシュタグが正しく取れているか確認できます</span>
          </label>
          {item.description && (
            <button
              type="button"
              className="btn"
              onClick={() => {
                if (navigator.clipboard && navigator.clipboard.writeText) {
                  navigator.clipboard.writeText(item.description)
                } else {
                  const ta = document.createElement('textarea')
                  ta.value = item.description
                  document.body.appendChild(ta)
                  ta.select()
                  document.execCommand('copy')
                  document.body.removeChild(ta)
                }
                setCopiedDesc(true)
                setTimeout(() => setCopiedDesc(false), 1500)
              }}
              title="本文全体をクリップボードにコピー"
              style={{
                padding: '2px 8px',
                fontSize: 11,
                background: 'rgba(255, 255, 255, 0.08)',
                color: copiedDesc ? '#4ade80' : '#94a3b8',
                border: '1px solid rgba(255, 255, 255, 0.12)',
                borderRadius: 4,
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                cursor: 'pointer',
              }}
            >
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" style={{display:'block'}}>
                <rect x="9" y="9" width="13" height="13" rx="2" ry="2" /><rect x="2" y="2" width="13" height="13" rx="2" ry="2" />
              </svg>
              {copiedDesc ? 'コピー完了' : 'コピー'}
            </button>
          )}
        </div>
        {item.description ? (
          <div
            style={{
              fontSize: 13,
              color: '#cbd5e1',
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-word',
              userSelect: 'text',
              WebkitUserSelect: 'text',
              MozUserSelect: 'text',
              cursor: 'text',
            }}
          >
            <HighlightedText text={item.description} />
          </div>
        ) : (
          // Explicit rather than hiding the whole block, so an empty result
          // reads as "nothing was captured for this item" (e.g. imported
          // before description capture existed, or the fetcher used
          // doesn't return post text) instead of looking like the panel
          // itself failed to load.
          <div style={{fontSize:13, color:'#64748b', fontStyle:'italic'}}>
            本文情報なし（取得時に保存されていないか、未取得です）
          </div>
        )}
      </div>

      {images.length > 1 && (
        <div style={{...SECTION.wrap, background:'#0f172a'}}>
          <label style={SECTION.label}>推論に使う画像 <span style={{fontWeight:400, textTransform:'none', fontSize:11}}>— 未選択なら最も大きい画像が自動で使われます</span></label>
          <div style={{display:'flex', flexWrap:'wrap', gap:8}}>
            <button
              onClick={()=>setSelectedImageIndex(null)}
              title="自動選択(最大サイズの画像)"
              style={{
                width:56, height:56, borderRadius:6, cursor:'pointer',
                display:'flex', alignItems:'center', justifyContent:'center',
                background:'#1e293b', color:'#94a3b8', fontSize:11,
                border: selectedImageIndex === null ? '2px solid #3b82f6' : '1px solid #334155',
              }}
            >自動</button>
            {images.map(img => (
              <button
                key={img.id ?? img.index}
                onClick={()=>setSelectedImageIndex(img.index)}
                title={`${img.index + 1}枚目でこの画像に対して提案する`}
                style={{
                  width:56, height:56, borderRadius:6, padding:0, cursor:'pointer', overflow:'hidden', position:'relative',
                  border: selectedImageIndex === img.index ? '2px solid #3b82f6' : '1px solid #334155',
                }}
              >
                <img src={img.id != null ? `/api/items/${item.id}/preview/?id=${img.id}` : `/api/items/${item.id}/preview/?index=${img.index}`} alt={`${img.index + 1}枚目`}
                  style={{width:'100%', height:'100%', objectFit:'cover', display:'block'}} />
                <span style={{position:'absolute', right:2, bottom:2, fontSize:10, color:'#fff',
                  background:'rgba(0,0,0,0.6)', borderRadius:3, padding:'0 3px'}}>{img.index + 1}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      <div style={{marginBottom:16}}>
        <button className="btn" onClick={runSuggest} disabled={suggesting} style={{fontSize:13}}>
          {suggesting ? '画像を解析中…' : (suggestionResult ? '🏷 再提案' : '🏷 AIでキャラ・タグを提案')}
        </button>
        <label style={{marginLeft:10, fontSize:11, color:'#94a3b8', cursor:'pointer'}} title="新規タイトルの逆引きに加え、ハッシュタグと登録済みキャラ名の表記違い(例: カタカナ表記のハッシュタグ↔登録済みのローマ字名)もDanbooruの別名情報で突き合わせます">
          <input type="checkbox" checked={suggestExternal} onChange={e=>setSuggestExternal(e.target.checked)} disabled={suggesting} style={{marginRight:4, verticalAlign:'middle'}} />
          Danbooruで新規タイトル・ハッシュタグの表記違いも照合(外部通信)
        </label>
        {haveTimm && (
          <select value={suggestModel} onChange={e=>setSuggestModel(e.target.value)} disabled={suggesting} style={{marginLeft:10, fontSize:11}}>
            <option value="default">標準モデル(軽量・高速)</option>
            <option value="canary">2026年学習の最新モデル(重い・初回は大きいダウンロード)</option>
          </select>
        )}
        <span style={{marginLeft:8, fontSize:11, color: suggestionResult && !suggestionResult.added ? '#f59e0b' : '#64748b'}}>
          {!suggestionResult ? (
            'プレビュー画像とキャラ既存データからキャラ・タイトル・タグを提案します（保存されるまで確定しません）'
          ) : suggestionResult.added ? (
            <>
              提案を反映済み（保存されるまで確定しません。内容は自由に編集できます）
              {suggestionResult.source && (
                <> — {suggestionResult.source === 'db' ? '既存データから'
                    : suggestionResult.source === 'tagger' ? '画像解析から'
                    : '既存データ＋画像解析から'}
                  {suggestionResult.source.includes('danbooru') && '（Danbooru照合で新規タイトルを推論）'}</>
              )}
              {images.length > 1 && suggestionResult.imagesAnalyzed > 1 && (
                <> （全{images.length}枚中{suggestionResult.imagesAnalyzed}枚の画像を解析）</>
              )}
              {images.length > 1 && suggestionResult.imagesAnalyzed <= 1 && suggestionResult.imageIndex != null && (
                <> （{suggestionResult.imageIndex + 1}枚目の画像を使用）</>
              )}
            </>
          ) : (
            <>
              提案できる情報が見つかりませんでした
              {suggestionResult.sampleSize === 0 && '（この作者の他のアイテムがまだありません）'}
              {suggestionResult.sampleSize > 0 && '（この作者の他のアイテムから十分な傾向が見つかりませんでした）'}
            </>
          )}
        </span>
        {suggestError && <div style={{marginTop:6, fontSize:12, color:'#f87171'}}>{suggestError}</div>}
      </div>

      {titleSuggestions.length > 0 && (
        <div style={{marginBottom:10, padding:'0 14px'}}>
          {titleMismatchWarning && (
            <div style={{
              marginBottom: 6, padding: '6px 10px', borderRadius: 6,
              background: 'rgba(245, 158, 11, 0.14)', border: '1px solid #f59e0b',
              color: '#fde68a', fontSize: 12,
            }}>
              ⚠️ {titleMismatchWarning}
            </div>
          )}
          <div style={{fontSize:11, color:'#94a3b8', marginBottom:6}}>
            AI提案候補(スコア高い順、クリックで追加/解除。作品名データベースに無い新規タイトルの可能性もあります。どれも違う場合は下のTitlesで直接手動選択・入力してください):
          </div>
          <div style={{display:'flex', flexDirection:'column', gap:6}}>
            {(showAllTitles ? titleSuggestions : titleSuggestions.slice(0, COLLAPSED_CANDIDATES)).map(t => {
              const isAdded = titleList.includes(t.name)
              const isExpanded = expandedTitleCandidate === t.name
              const tier = candidateSourceTier(t.contributors)
              return (
                <div key={t.name} style={{border:'1px solid #334155', borderRadius:6, background:'#1e293b'}}>
                  <div style={{display:'flex', alignItems:'center', gap:8, padding:'6px 10px'}}>
                    <button className="btn" onClick={()=>toggleTitleCandidate(t.name)}
                      style={{fontSize:12, background: isAdded ? '#166534' : '#334155', color:'#f1f5f9'}}>
                      {isAdded ? '✓ 追加済み' : '＋ 追加'}
                    </button>
                    <span style={{fontSize:13, color:'#f1f5f9', fontWeight:600}}>{t.group_mismatch ? '⚠️ ' : ''}{t.name}</span>
                    <span style={{fontSize:11, color:'#94a3b8'}}>score {t.score}</span>
                    {t.group_mismatch && (
                      <span title="提案キャラの所属グループと一致していないタイトルです"
                        style={{fontSize:11, padding:'2px 6px', borderRadius:4, background:'rgba(245,158,11,0.2)', border:'1px solid #f59e0b', color:'#fde68a'}}>
                        ⚠️ キャラと別グループ
                      </span>
                    )}
                    {tier === 'low_only' && (
                      <span title="作家履歴・タグ類似度など、他アイテムからの類推のみが根拠です。画像やハッシュタグを直接見て判断したものではありません"
                        style={{fontSize:11, padding:'2px 6px', borderRadius:4, background:'#78350f', color:'#fde68a'}}>
                        ⚠ 類推のみ
                      </span>
                    )}
                    {tier === 'mixed' && (
                      <span title="作家履歴・タグ類似度による類推と、それ以外の根拠(ハッシュタグ/タガー直接認識/Danbooru照合など)が両方とも支持しています"
                        style={{fontSize:11, padding:'2px 6px', borderRadius:4, background:'#1e3a8a', color:'#bfdbfe'}}>
                        🔀 混合根拠
                      </span>
                    )}
                    {t.contributors && (
                      <button className="btn" onClick={()=>setExpandedTitleCandidate(isExpanded ? null : t.name)}
                        style={{fontSize:11, marginLeft:'auto', background:'transparent', color:'#60a5fa'}}>
                        {isExpanded ? '詳細を閉じる ▲' : '根拠を見る ▼'}
                      </button>
                    )}
                  </div>
                  {isExpanded && t.contributors && (
                    <div style={{padding:'0 10px 8px', fontSize:11, color:'#cbd5e1'}}>
                      {t.contributors.map((ct, i) => (
                        <div key={i} style={{padding:'3px 0', borderTop: i>0 ? '1px solid #334155' : 'none'}}>
                          <span style={{color:'#93c5fd'}}>{SOURCE_LABELS[ct.source] || ct.source}</span>
                          {' '}(確信度 {ct.confidence})
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )
            })}
            {titleSuggestions.length > COLLAPSED_CANDIDATES && (
              <button className="btn" onClick={()=>setShowAllTitles(v => !v)}
                style={{fontSize:11, alignSelf:'flex-start', background:'transparent', color:'#60a5fa'}}>
                {showAllTitles ? '上位だけ表示 ▲' : `他${titleSuggestions.length - COLLAPSED_CANDIDATES}件の候補を表示 ▼`}
              </button>
            )}
          </div>
        </div>
      )}

      <TagField
        label="Titles ★"
        hint="このイラストの作品名・シリーズ名を選択してください"
        list={titleList} setList={setTitleList}
        allOptions={allTitles} setAllOptions={setAllTitles}
        selectPlaceholder="タイトルを検索、または新規入力（必須）"
      />

      {titleCandidates.length > 0 && (
        <div style={{marginTop:-10, marginBottom:16, padding:'0 14px'}}>
          <div style={{fontSize:11, color:'#f59e0b', marginBottom:6}}>
            確信度は低いですが、候補です(クリックで追加):
          </div>
          <div style={{display:'flex', flexWrap:'wrap', gap:6}}>
            {titleCandidates.map(t => (
              <button key={t} className="btn" style={{fontSize:12, background:'#78350f', color:'#fef3c7'}} onClick={()=>acceptTitleCandidate(t)}>
                {t}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* タイトル提案・入力の直後に領域指定を配置（複数人のときは画像上で領域を確認しやすくする） */}
      {regionSlot}

      {/* SOLOの場合のみキャラ提案を表示（SOLO以外は領域指定側でキャラを割り当てるため非表示） */}
      {isSolo && charCandidates.length > 0 && (
        <div style={{marginBottom:10, padding:'0 14px'}}>
          <div style={{fontSize:11, color:'#94a3b8', marginBottom:6}}>
            AI提案候補(スコア高い順、クリックで追加/解除。どれも違う場合は下のCharactersで直接手動選択してください):
          </div>
          <div style={{display:'flex', flexDirection:'column', gap:6}}>
            {(showAllChars ? charCandidates : charCandidates.slice(0, COLLAPSED_CANDIDATES)).map(c => {
              const isAdded = charList.includes(c.name)
              const isExpanded = expandedCandidate === c.name
              const tier = candidateSourceTier(c.contributors)
              return (
                <div key={c.name} style={{border:'1px solid #334155', borderRadius:6, background:'#1e293b'}}>
                  <div style={{display:'flex', alignItems:'center', gap:8, padding:'6px 10px'}}>
                    <button className="btn" onClick={()=>toggleCharCandidate(c.name)}
                      style={{fontSize:12, background: isAdded ? '#166534' : '#334155', color:'#f1f5f9'}}>
                      {isAdded ? '✓ 追加済み' : '＋ 追加'}
                    </button>
                    <span style={{fontSize:13, color:'#f1f5f9', fontWeight:600}}>{c.name}</span>
                    <span style={{fontSize:11, color:'#94a3b8'}}>score {c.score}</span>
                    {tier === 'low_only' && (
                      <span title="作家履歴・タグ類似度など、他アイテムからの類推のみが根拠です。画像やハッシュタグを直接見て判断したものではありません"
                        style={{fontSize:11, padding:'2px 6px', borderRadius:4, background:'#78350f', color:'#fde68a'}}>
                        ⚠ 類推のみ
                      </span>
                    )}
                    {tier === 'mixed' && (
                      <span title="作家履歴・タグ類似度による類推と、それ以外の根拠(ハッシュタグ/タガー直接認識/分類器など)が両方とも支持しています"
                        style={{fontSize:11, padding:'2px 6px', borderRadius:4, background:'#1e3a8a', color:'#bfdbfe'}}>
                        🔀 混合根拠
                      </span>
                    )}
                    {c.contributors && (
                      <button className="btn" onClick={()=>setExpandedCandidate(isExpanded ? null : c.name)}
                        style={{fontSize:11, marginLeft:'auto', background:'transparent', color:'#60a5fa'}}>
                        {isExpanded ? '詳細を閉じる ▲' : '根拠を見る ▼'}
                      </button>
                    )}
                  </div>
                  {isExpanded && c.contributors && (
                    <div style={{padding:'0 10px 8px', fontSize:11, color:'#cbd5e1'}}>
                      {c.contributors.map((ct, i) => (
                        <div key={i} style={{padding:'3px 0', borderTop: i>0 ? '1px solid #334155' : 'none'}}>
                          <span style={{color:'#93c5fd'}}>{SOURCE_LABELS[ct.source] || ct.source}</span>
                          {' '}(確信度 {ct.confidence})
                          {ct.images_total > 1 && (
                            <> — <span style={{color:'#86efac'}}>{ct.images_total}枚中{ct.images_with}枚で検出</span>
                              {ct.image_indices && ct.image_indices.length > 0 && <>（{ct.image_indices.map(i => i + 1).join(', ')}枚目）</>}
                            </>
                          )}
                          {ct.raw_name && ct.raw_name !== c.name && (
                            <> — タガー認識: <span style={{color:'#fbbf24'}}>「{ct.raw_name}」</span>
                              {ct.match_method && <> → {MATCH_METHOD_LABELS[ct.match_method] || ct.match_method}</>}
                            </>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )
            })}
            {charCandidates.length > COLLAPSED_CANDIDATES && (
              <button className="btn" onClick={()=>setShowAllChars(v => !v)}
                style={{fontSize:11, alignSelf:'flex-start', background:'transparent', color:'#60a5fa'}}>
                {showAllChars ? '上位だけ表示 ▲' : `他${charCandidates.length - COLLAPSED_CANDIDATES}件の候補を表示 ▼`}
              </button>
            )}
          </div>
        </div>
      )}

      <div style={SECTION.wrap}>
        <label style={SECTION.label}>Characters</label>
        <CharacterPicker charList={charList} setCharList={setCharList} allChars={allChars} titles={titleList} />
      </div>

      <div style={SECTION.wrap}>
        <label style={SECTION.label}>Artist</label>
        <input
          style={{width:'100%', background:'#0f172a', color:'#f1f5f9', border:'1px solid #334155',
            borderRadius:6, padding:'9px 12px', fontSize:14, boxSizing:'border-box'}}
          value={artist} onChange={e=>setArtist(e.target.value)}
          placeholder="作者名 / Twitter ID"
        />
      </div>

      <div style={SECTION.wrap}>
        <label style={SECTION.label}>Situation</label>
        <div style={{display:'flex', gap:8, flexWrap:'wrap', alignItems:'center'}}>
          {situationsList.map(s=>(
            <button key={s.value} type="button" onClick={()=>setSituation(prev => prev === s.value ? '' : s.value)}
              style={getSituationButtonStyle(s.value, situation===s.value, false)}
            >{s.label || '—'}</button>
          ))}
          {!showAddSituation && (
            <button
              type="button"
              onClick={() => setShowAddSituation(true)}
              style={{
                padding:'6px 12px', borderRadius:6, border:'1px dashed #475569', cursor:'pointer',
                fontSize:12, background:'transparent', color:'#94a3b8'
              }}
              title="新しいカスタムSituationを追加"
            >
              ＋ 新規Situation追加
            </button>
          )}
        </div>
        {showAddSituation && (
          <div style={{display:'flex', gap:8, alignItems:'center', marginTop:10}}>
            <input
              type="text"
              placeholder="新しいSituation名 (例: COMIC, NSFW...)"
              value={newSituationInput}
              onChange={e => setNewSituationInput(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') handleAddSituation() }}
              style={{
                background:'#0f172a', color:'#f1f5f9', border:'1px solid #334155',
                borderRadius:6, padding:'6px 10px', fontSize:13, width:260, boxSizing:'border-box'
              }}
              autoFocus
            />
            <button
              type="button"
              className="btn"
              onClick={handleAddSituation}
              style={{background:'#2563eb', color:'#fff', padding:'6px 14px', fontSize:12, fontWeight:600}}
            >
              追加して選択
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => { setShowAddSituation(false); setNewSituationInput('') }}
              style={{padding:'6px 10px', fontSize:12}}
            >
              キャンセル
            </button>
          </div>
        )}
      </div>

      <div style={SECTION.wrap}>
        <label style={SECTION.label}>Tags <span style={{fontWeight:400, textTransform:'none', fontSize:11}}>(カンマ区切り)</span></label>
        <input
          style={{width:'100%', background:'#0f172a', color:'#f1f5f9', border:'1px solid #334155',
            borderRadius:6, padding:'9px 12px', fontSize:14, boxSizing:'border-box'}}
          value={tags} onChange={e=>setTags(e.target.value)}
          placeholder="tag1, tag2, tag3"
        />
      </div>

      {showOwnActions && (
        <div style={{display:'flex', gap:8, marginTop:4}}>
          <button className="btn" style={{background:'#3b82f6', color:'#fff', padding:'10px 24px', fontSize:14, fontWeight:600}}
            onClick={save} disabled={loading}>
            {loading ? '保存中…' : '保存'}
          </button>
          <button className="btn" style={{padding:'10px 16px'}} onClick={onClose}>{closeLabel}</button>
        </div>
      )}
    </div>
  )
}

export function ItemQueuePanel({
  item,
  onClose,
  onSaved,
  onDirtyChange,
  closeLabel = 'スキップ（後で対応）',
  initialSuggestion = null,
  compactQueueLayout = false,
}){
  const [situationDraft, setSituationDraft] = useState((item.situation || '').toUpperCase())
  const [titlesDraft, setTitlesDraft] = useState(item.titles || [])
  const [suggestion, setSuggestion] = useState(initialSuggestion)
  const [fieldsDirty, setFieldsDirty] = useState(false)
  const [regionDirty, setRegionDirty] = useState(false)
  const [manualShowRegion, setManualShowRegion] = useState(null)

  useEffect(() => {
    if (initialSuggestion) setSuggestion(initialSuggestion)
  }, [initialSuggestion])
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  const fieldsRef = useRef(null)
  const boxesRef = useRef(null)
  const situationRef = useRef(situationDraft)
  situationRef.current = situationDraft

  useEffect(() => {
    const s = (item.situation || '').toUpperCase()
    situationRef.current = s
    setSituationDraft(s)
    setTitlesDraft(item.titles || [])
    setManualShowRegion(null)
    setFieldsDirty(false)
    setRegionDirty(false)
  }, [item.id])

  const handleSituationChange = useCallback((newSit) => {
    const s = (newSit || '').toUpperCase()
    if (situationRef.current !== s) {
      situationRef.current = s
      setSituationDraft(s)
      setManualShowRegion(null)
    }
  }, [])

  const showRegionSection = manualShowRegion !== null ? manualShowRegion : true

  useEffect(()=>{
    if(!showRegionSection){
      setRegionDirty(false)
      boxesRef.current = null
    }
  }, [showRegionSection])

  useEffect(()=>{
    if(onDirtyChange) onDirtyChange(fieldsDirty || regionDirty)
  }, [fieldsDirty, regionDirty, onDirtyChange])

  const handleRegionCharactersChange = useCallback((chars) => {
    if (fieldsRef.current && fieldsRef.current.syncRegionCharacters) {
      fieldsRef.current.syncRegionCharacters(chars)
    }
  }, [])

  async function handleSave(){
    if(!fieldsRef.current) return
    setSaving(true)
    setError('')
    try{
      const payload = fieldsRef.current.getPayload()

      // Current labeled regions from RegionAnnotator
      let currentRegions = (showRegionSection && boxesRef.current) ? (boxesRef.current.getPayload() || []) : []
      const formCharSet = new Set((payload.characters || []).map(c => (c || '').trim()).filter(Boolean))

      // Remove any character that the user explicitly removed in EditFields from regions too
      if (showRegionSection && currentRegions.length > 0) {
        currentRegions = currentRegions
          .map(r => ({
            ...r,
            characters: (r.characters || []).map(c => (c || '').trim()).filter(c => c && formCharSet.has(c)),
          }))
          .filter(r => r.characters.length > 0)
      }

      const regionChars = [...new Set(currentRegions.flatMap(r => r.characters || []))]
        .map(c => (c || '').trim()).filter(Boolean)

      // When regions are actively being specified with labeled characters,
      // characters omitted from the regions should NOT be registered.
      if (showRegionSection && regionChars.length > 0) {
        payload.characters = regionChars
      }

      const j = await saveItemFields(item.id, payload)
      let latestItem = j.item

      await handleGroupingResponse(item.id, j)

      // Normalize regions to detect changes (user edits OR unsaved AI proposals accepted as-is)
      const normalizeRegions = (regs) => regs.map(r => ({
        image_index: r.image_index ?? null,
        box: r.box,
        polygon: Array.isArray(r.polygon) && r.polygon.length >= 3 ? r.polygon : null,
        characters: [...new Set((r.characters || []).map(c => (c || '').trim()).filter(Boolean))].sort(),
      })).sort((a, b) => (a.image_index ?? 0) - (b.image_index ?? 0) || (a.box[0] - b.box[0]))

      const existingNorm = normalizeRegions(item.character_regions || [])
      const currentNorm = normalizeRegions(currentRegions)
      const regionsDiffer = JSON.stringify(currentNorm) !== JSON.stringify(existingNorm)

      if (showRegionSection && boxesRef.current && (regionDirty || regionsDiffer)) {
        const j2 = await saveCharacterRegions(item.id, currentRegions)
        latestItem = j2.item
        await handleGroupingResponse(item.id, j2)
      }

      setFieldsDirty(false)
      setRegionDirty(false)
      if(onSaved) onSaved(latestItem)
    }catch(e){
      setError('保存に失敗しました: ' + (e && e.message ? e.message : String(e)))
    }finally{
      setSaving(false)
    }
  }

  const regionSection = (
    <div style={compactQueueLayout ? { flex: '1 1 0', minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' } : undefined}>
      {showRegionSection ? (
        <div style={compactQueueLayout
          ? { marginTop: 4, marginBottom: 4, background: '#0f172a', borderRadius: 6, padding: '6px 8px', flex: '1 1 0', minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }
          : { marginTop: 16, marginBottom: 16, background: '#0f172a', borderRadius: 8, padding: '12px 14px' }
        }>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: compactQueueLayout ? 4 : 10, flexShrink: 0 }}>
            <label style={{color:'#94a3b8', fontSize:11, fontWeight:600, letterSpacing:'0.08em', textTransform:'uppercase', display:'block'}}>
              領域ラベル付け <span style={{fontWeight:400, textTransform:'none', fontSize:11}}>— 複数キャラが写っている場合、どの矩形が誰かを割り当ててください</span>
            </label>
            <button
              type="button"
              onClick={()=>setManualShowRegion(false)}
              style={{background:'none', border:'none', color:'#64748b', fontSize:12, cursor:'pointer', textDecoration:'underline', padding:0}}
            >
              領域指定を隠す
            </button>
          </div>
          <RegionAnnotator
            item={item}
            titles={titlesDraft}
            proposedRegions={suggestion?.proposed_regions || null}
            showOwnActions={false}
            boxesRef={boxesRef}
            onDirtyChange={setRegionDirty}
            onCharactersChange={handleRegionCharactersChange}
            compact={compactQueueLayout}
          />
        </div>
      ) : (
        <div style={{marginTop:8, marginBottom:16}}>
          <button
            type="button"
            onClick={()=>setManualShowRegion(true)}
            style={{
              background:'#0f172a', border:'1px dashed #334155', color:'#94a3b8',
              borderRadius:6, padding:'8px 14px', fontSize:12, cursor:'pointer',
              display:'inline-flex', alignItems:'center', gap:6
            }}
          >
            <span>＋</span> 領域指定（バウンディングボックス）を追加・編集
          </button>
        </div>
      )}
    </div>
  )

  return (
    <div style={compactQueueLayout ? { display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 } : undefined}>
      <ItemEditForm
        item={item}
        onClose={onClose}
        closeLabel={closeLabel}
        initialSuggestion={initialSuggestion}
        showOwnActions={false}
        fieldsRef={fieldsRef}
        onSituationChange={handleSituationChange}
        onTitlesChange={setTitlesDraft}
        onDirtyChange={setFieldsDirty}
        onSuggestionApplied={setSuggestion}
        regionSlot={regionSection}
        compactQueueLayout={compactQueueLayout}
      />

      {error && <div style={{marginTop:6, fontSize:12, color:'#f87171', flexShrink: 0}}>{error}</div>}

      <div style={compactQueueLayout
        ? { display:'flex', gap:8, marginTop:8, paddingTop:8, borderTop:'1px solid #334155', flexShrink: 0 }
        : { display:'flex', gap:8, marginTop:16 }
      }>
        <button className="btn" style={{background:'#3b82f6', color:'#fff', padding:'8px 24px', fontSize:14, fontWeight:600}}
          onClick={handleSave} disabled={saving}>
          {saving ? '保存中…' : '保存'}
        </button>
        <button className="btn" style={{padding:'8px 16px'}} onClick={onClose}>{closeLabel}</button>
      </div>
    </div>
  )
}

export default function EditFields({ item, onClose, onSaved }){
  return (
    // zIndex above .preview-modal-backdrop's 1400 (styles.css) — opening
    // this from the gallery's lightbox (PreviewPane.jsx) used to render it
    // fully hidden behind that still-open backdrop, since paint order
    // follows z-index, not DOM order, for stacked position:fixed elements.
    <div
      style={{position:'fixed', left:0, right:0, top:0, bottom:0, background:'rgba(0,0,0,0.65)', zIndex:1500}}
      onClick={onClose}
      onWheel={e=>e.stopPropagation()}
    >
      <div
        style={{width:840, maxWidth:'94%', margin:'2.5% auto', background:'#1e293b',
          borderRadius:12, padding:'20px 24px', maxHeight:'92vh', overflowY:'auto',
          overscrollBehavior:'contain',
          boxShadow:'0 12px 48px rgba(0,0,0,0.7)'}}
        onClick={e=>e.stopPropagation()}
        onWheel={e=>e.stopPropagation()}
      >
        <ItemQueuePanel
          item={item}
          onClose={onClose}
          closeLabel="キャンセル"
          onSaved={(newItem)=>{
            if(onSaved) onSaved(newItem)
            onClose()
          }}
        />
      </div>
    </div>
  )
}
