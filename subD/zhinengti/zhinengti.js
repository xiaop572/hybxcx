// subpageC/diagnosis/diagnosis.js
const util = require('../../utils/util')
const miniappOpenApi = require('../../utils/miniapp-open-api')
const { stripFaceLandmarkReferences, isFaceConcernIssue, formatAssistantText } = require('../../utils/face-analysis-text')
const { renderModelMarkdown } = require('../../utils/model-markdown')
const { req } = require('../../utils/request')

const DIAGNOSIS_CONVERSATION_KEY = 'miniappDiagnosisConversationId'
const ENABLE_DIAGNOSIS_HISTORY_RESTORE = true
const SHOW_DIAGNOSIS_HISTORY_BUTTON = true
const HISTORY_RESTORE_TIMEOUT_MS = 300000
const HISTORY_RESTORE_MESSAGE_LIMIT = 20
let diagnosisImageFileSequence = 0
const REPORT_SECTION_TITLES = ['识别判断', '治疗方案', '生活建议', '预测建议']
const H5_SECTION_TITLES = ['1.识别判断', '2.治疗方案(详情请看下面的说明图)', '3.生活建议', '4.预测建议']
const DEFAULT_MOLE_FOCUS_NOTE = '问题：这处疑似色素痣需要继续关注边界、颜色和后续变化情况。解决：建议先做专业皮肤检测和面诊评估，再根据实际边界、深浅和位置选择更合适的处理方式。'
const IMAGE_KEYS = [
  'annotated_image', 'annotatedImage', 'processed_image', 'processedImage',
  'result_image', 'resultImage', 'analysis_image', 'analysisImage',
  'face_image', 'faceImage', 'image_url', 'imageUrl', 'image', 'img', 'photo',
  'picurl', 'picUrl', 'dataUrl', 'imageBase64', 'overlayImageBase64', 'base64',
  'url', 'src', 'source', 'sourceImageBase64', 'originalImageBase64'
]

function formatThinkingForDisplay(thinking) {
  if (!thinking) return thinking
  return Object.assign({}, thinking, { model: '小慧', content: formatAssistantText(thinking.content) })
}

function coalesce() {
  for (let i = 0; i < arguments.length; i += 1) {
    const text = String(arguments[i] === undefined || arguments[i] === null ? '' : arguments[i]).trim()
    if (text) return text
  }
  return ''
}

function normalizeText(value) {
  if (value === undefined || value === null) {
    return ''
  }
  if (typeof value === 'string') {
    return stripFaceLandmarkReferences(value).replace(/\r/g, '').trim()
  }
  if (Array.isArray(value)) {
    return value.map(item => normalizeText(item)).filter(Boolean).join('\n')
  }
  if (typeof value === 'object') {
    return Object.keys(value).map(key => {
      const text = normalizeText(value[key])
      return text ? `${key}：${text}` : ''
    }).filter(Boolean).join('\n')
  }
  return String(value).trim()
}

function isConversationMissingError(error) {
  return /会话不存在|conversation\s+not\s+found|not\s+found/i.test(String((error && error.message) || error || ''))
}

// 面诊结果可能出现在会话列表摘要、消息 meta，或详情接口的结果索引中。
// 统一判断，避免摘要字段缺失时把面诊会话显示成普通聊天。
function hasFaceDiagnosisPayload(value) {
  if (!value) return false
  if (Array.isArray(value)) return value.some(item => hasFaceDiagnosisPayload(item))
  if (typeof value !== 'object') return false
  if (value.faceVisionAnalysis && typeof value.faceVisionAnalysis === 'object') return true
  if (value.faceConsultResult && typeof value.faceConsultResult === 'object') return true
  if (Array.isArray(value.faceVisionAnalyses) && value.faceVisionAnalyses.length) return true
  if (Array.isArray(value.faceConsultResults) && value.faceConsultResults.length) return true
  if (value.type === 'face_consult_result') return true
  if (value.meta && hasFaceDiagnosisPayload(value.meta)) return true
  if (Array.isArray(value.messages) && value.messages.some(item => hasFaceDiagnosisPayload(item))) return true
  if (value._historySnapshot && hasFaceDiagnosisPayload(value._historySnapshot)) return true
  return false
}

function getLatestHistoryResult(snapshot, key) {
  const list = Array.isArray(snapshot && snapshot[key]) ? snapshot[key] : []
  if (!list.length) return null
  const item = list[list.length - 1] || {}
  return item[key === 'faceVisionAnalyses' ? 'faceVisionAnalysis' : 'faceConsultResult'] || null
}

function mergeHistoryDiagnosisMeta(item, snapshot) {
  const source = item && typeof item === 'object' ? item : {}
  const meta = source.meta && typeof source.meta === 'object' ? source.meta : {}
  const sourceId = String(source.id || source.messageId || '')
  const visionIndex = Array.isArray(snapshot && snapshot.faceVisionAnalyses) ? snapshot.faceVisionAnalyses : []
  const consultIndex = Array.isArray(snapshot && snapshot.faceConsultResults) ? snapshot.faceConsultResults : []
  const consult = source.faceConsultResult || meta.faceConsultResult ||
    (sourceId && consultIndex.find(entry => String(entry && entry.messageId) === sourceId)?.faceConsultResult)
  const vision = source.faceVisionAnalysis || meta.faceVisionAnalysis || (consult && consult.faceVisionAnalysis) ||
    (sourceId && visionIndex.find(entry => String(entry && entry.messageId) === sourceId)?.faceVisionAnalysis)
  let nextMeta = consult ? Object.assign({}, consult, meta, { faceConsultResult: consult }) : meta
  if (vision && !nextMeta.faceVisionAnalysis) {
    nextMeta = Object.assign({}, nextMeta, { faceVisionAnalysis: vision })
  }
  if (nextMeta !== meta) {
    return Object.assign({}, source, { meta: nextMeta, faceVisionAnalysis: vision || source.faceVisionAnalysis || null, faceConsultResult: consult || source.faceConsultResult || null })
  }
  return source
}

function normalizeMessageResponse(result, fallbackConversationId) {
  const meta = result && result.meta ? result.meta : {}
  const faceVisionAnalysis = (result && result.faceVisionAnalysis) ||
    (meta && meta.faceVisionAnalysis) ||
    null
  return {
    conversationId: coalesce(result && result.conversationId, fallbackConversationId),
    reply: coalesce(result && result.reply, result && result.message),
    message: coalesce(result && result.message),
    meta: faceVisionAnalysis && !meta.faceVisionAnalysis
      ? Object.assign({}, meta, { faceVisionAnalysis })
      : meta,
    faceVisionAnalysis,
    raw: result,
    followups: Array.isArray(result && result.followupQuestions)
      ? result.followupQuestions
      : Array.isArray(meta && meta.followupQuestions)
        ? meta.followupQuestions
        : []
  }
}

function buildReplyText(normalized) {
  const reply = stripFaceLandmarkReferences(coalesce(normalized && normalized.reply, normalized && normalized.message))
  // Recommended questions are rendered separately as links below the report.
  return reply || '本轮分析已完成，但暂未拿到正式回复文本，请稍后再试。'
}

function wrapImage(value) {
  const text = String(value || '').trim()
  if (!text) {
    return ''
  }
  if (/^(https?:|wxfile:|cloud:\/\/|file:\/\/)/i.test(text) || /^data:image\/\w+;base64,/i.test(text)) {
    return text
  }
  if (text.indexOf('/') === 0) {
    return `${util.baseUrl}${text}`
  }
  if (/^[A-Za-z0-9+/=\s]+$/.test(text) && text.length > 120) {
    return `data:image/jpeg;base64,${text.replace(/\s+/g, '')}`
  }
  return ''
}

function isBase64Image(value) {
  return /^data:image\/\w+;base64,/i.test(String(value || ''))
}

function resolveBase64Image(value) {
  if (!isBase64Image(value)) {
    return Promise.resolve(value)
  }
  return new Promise(resolve => {
    const match = /^data:image\/(\w+);base64,(.*)$/i.exec(String(value || ''))
    if (!match || !wx.base64ToArrayBuffer || !wx.getFileSystemManager || !wx.env || !wx.env.USER_DATA_PATH) {
      resolve(value)
      return
    }
    const format = String(match[1] || 'jpeg').toLowerCase()
    const sequence = ++diagnosisImageFileSequence
    const filePath = `${wx.env.USER_DATA_PATH}/zhinengti_image_${Date.now()}_${sequence}.${format}`
    try {
      const buffer = wx.base64ToArrayBuffer(match[2])
      wx.getFileSystemManager().writeFile({
        filePath,
        data: buffer,
        encoding: 'binary',
        success: () => resolve(filePath),
        fail: () => resolve(value)
      })
    } catch (err) {
      resolve(value)
    }
  })
}

function hydrateBase64Images(target) {
  if (!target) {
    return Promise.resolve(target)
  }
  const nextTarget = JSON.parse(JSON.stringify(target))
  const tasks = []
  const walk = source => {
    if (!source || typeof source !== 'object') {
      return
    }
    Object.keys(source).forEach(key => {
      const value = source[key]
      if (isBase64Image(value)) {
        tasks.push(resolveBase64Image(value).then(filePath => {
          source[key] = filePath
        }))
        return
      }
      if (value && typeof value === 'object') {
        walk(value)
      }
    })
  }
  walk(nextTarget)
  if (!tasks.length) {
    return Promise.resolve(nextTarget)
  }
  return Promise.all(tasks).then(() => nextTarget)
}

function findImageValue(source, depth) {
  if (!source || depth > 4) {
    return ''
  }
  if (typeof source === 'string') {
    return wrapImage(source)
  }
  if (Array.isArray(source)) {
    for (let i = 0; i < source.length; i += 1) {
      const found = findImageValue(source[i], depth + 1)
      if (found) return found
    }
    return ''
  }
  if (typeof source === 'object') {
    for (let i = 0; i < IMAGE_KEYS.length; i += 1) {
      const found = wrapImage(source[IMAGE_KEYS[i]])
      if (found) return found
    }
    const keys = Object.keys(source)
    for (let i = 0; i < keys.length; i += 1) {
      const found = findImageValue(source[keys[i]], depth + 1)
      if (found) return found
    }
  }
  return ''
}

function getRenderedImages(meta) {
  return meta && meta.renderedImages && typeof meta.renderedImages === 'object' ? meta.renderedImages : {}
}

function getRenderedAsset(meta, key, fallbackTitle) {
  const asset = getRenderedImages(meta)[key]
  if (!asset || typeof asset !== 'object') {
    return null
  }
  const image = findImageValue(asset, 0)
  if (!image) {
    return null
  }
  return {
    title: normalizeText(asset.title) || fallbackTitle || '',
    desc: normalizeText(asset.summary || asset.note || asset.desc || ''),
    image,
    raw: asset
  }
}

function readStorageText(key) {
  try {
    return normalizeText(wx.getStorageSync(key) || '')
  } catch (e) {
    return ''
  }
}

function getOriginalFaceImage(meta, localImage) {
  const local = wrapImage(localImage)
  if (local) {
    return local
  }
  const storagePath = readStorageText('faceImagePath')
  if (storagePath) {
    return storagePath
  }
  const storageImage = wrapImage(readStorageText('faceBase64'))
  if (storageImage) {
    return storageImage
  }
  const face = meta && meta.face ? meta.face : {}
  return findImageValue({
    sourceImageBase64: face.sourceImageBase64 || face.originalImageBase64 || meta && meta.sourceImageBase64 || meta && meta.originalImageBase64,
    sourceImagePath: face.sourceImagePath || meta && meta.sourceImagePath,
    originalImagePath: face.originalImagePath || meta && meta.originalImagePath
  }, 0)
}

// 新协议使用千问视觉返回的原图像素框，不再依赖旧的 68 点关键点数据。
function buildFaceVisionPreviewCard(source, vision) {
  const analysis = vision && typeof vision === 'object' ? vision : {}
  const imageSize = analysis.imageSize && typeof analysis.imageSize === 'object' ? analysis.imageSize : {}
  const width = Number(imageSize.width || 0)
  const height = Number(imageSize.height || 0)
  if (!source || width <= 0 || height <= 0) {
    return null
  }
  const issues = Array.isArray(analysis.issues) ? analysis.issues.filter(isFaceConcernIssue) : []
  const boxes = issues.map((issue, index) => {
    const rawBox = issue && Array.isArray(issue.box) && issue.box.length >= 4
      ? issue.box
      : issue && issue.bbox
    const box = normalizeDetectionBbox(rawBox, width, height)
    if (!box) {
      return null
    }
    return {
      style: [
        `left:${box.x1 / width * 100}%`,
        `top:${box.y1 / height * 100}%`,
        `width:${box.width / width * 100}%`,
        `height:${box.height / height * 100}%`
      ].join(';') + ';',
      label: String(index + 1)
    }
  }).filter(Boolean)
  return {
    source,
    frameStyle: `padding-top:${height / width * 100}%;`,
    imageStyle: 'width:100%;height:100%;left:0;top:0;',
    width,
    height,
    points: [],
    boxes
  }
}

function buildFaceVisionBlocks(vision) {
  const analysis = vision && typeof vision === 'object' ? vision : {}
  const issues = Array.isArray(analysis.issues) ? analysis.issues.filter(isFaceConcernIssue) : []
  const blocks = issues.map((issue, index) => ({
      title: normalizeText(issue && (issue.title || issue.issue || issue.category)) || `面部关注点${index + 1}`,
    desc: normalizeText(issue && issue.description) || '请结合专业面诊进一步评估。',
    refs: '',
    consult: Array.isArray(issue && issue.possibleOptions) ? issue.possibleOptions.map(normalizeText).filter(Boolean).join('、') : '',
    tip: [normalizeText(issue && issue.severity), normalizeText(issue && issue.priority)]
      .filter(Boolean).join(' · ')
  })).filter(item => item.title || item.desc || item.consult || item.tip)
  const caveats = Array.isArray(analysis.caveats) ? analysis.caveats.map(normalizeText).filter(Boolean) : []
  if (caveats.length) {
    blocks.push({ title: '识别提示', desc: caveats.join('\n'), refs: '', consult: '', tip: '' })
  }
  if (analysis.disclaimer) {
    blocks.push({ title: '免责声明', desc: normalizeText(analysis.disclaimer), refs: '', consult: '', tip: '' })
  }
  if (!blocks.length && analysis.status === 'failed') {
    blocks.push({
      title: '识别失败',
      desc: normalizeText(analysis.error) || '视觉识别暂不可用，请稍后重试。',
      refs: '',
      consult: '',
      tip: ''
    })
  }
  return blocks
}

function buildFaceVisionIssueList(vision) {
  const analysis = vision && typeof vision === 'object' ? vision : {}
  const issues = Array.isArray(analysis.issues) ? analysis.issues.filter(isFaceConcernIssue) : []
  return issues.map((issue, index) => {
    const confidence = issue && issue.confidence !== undefined && issue.confidence !== null && issue.confidence !== ''
      ? Number(issue.confidence)
      : NaN
    return {
      index: index + 1,
      showTitle: !(issue && issue.status === 'normal'),
      statusText: issue && issue.status === 'concern' ? '需关注'
        : issue && issue.status === 'normal' ? '未见明显问题'
          : issue && issue.status === 'uncertain' ? '待确认' : '',
      hasBox: !!normalizeDetectionBbox(issue && (Array.isArray(issue.box) && issue.box.length >= 4 ? issue.box : issue.bbox),
        Number(analysis.imageSize && analysis.imageSize.width || 0), Number(analysis.imageSize && analysis.imageSize.height || 0)),
      category: normalizeText(issue && issue.category),
      title: normalizeText(issue && (issue.title || issue.issue || issue.category)) || `面部关注点${index + 1}`,
      description: normalizeText(issue && issue.description) || '请结合专业面诊进一步评估。',
      severity: normalizeText(issue && issue.severity),
      priority: normalizeText(issue && issue.priority),
      solutions: Array.isArray(issue && issue.possibleOptions)
        ? issue.possibleOptions.map(normalizeText).filter(Boolean) : [],
      possibleOptionsText: Array.isArray(issue && issue.possibleOptions)
        ? issue.possibleOptions.map(normalizeText).filter(Boolean).join('、')
        : '',
      confidenceText: Number.isFinite(confidence)
        ? `${Math.round(Math.max(0, Math.min(1, confidence)) * 100)}%`
        : ''
    }
  })
}

function normalizeDetectionBbox(rawBbox, width, height) {
  if (!Array.isArray(rawBbox) || rawBbox.length < 4 || width <= 0 || height <= 0) {
    return null
  }
  const x1 = Math.max(0, Math.min(width, Number(rawBbox[0] || 0)))
  const y1 = Math.max(0, Math.min(height, Number(rawBbox[1] || 0)))
  const x2 = Math.max(0, Math.min(width, Number(rawBbox[2] || 0)))
  const y2 = Math.max(0, Math.min(height, Number(rawBbox[3] || 0)))
  if (!(x2 > x1 && y2 > y1)) {
    return null
  }
  return {
    x1,
    y1,
    x2,
    y2,
    width: x2 - x1,
    height: y2 - y1
  }
}

function clampViewBox(box, width, height) {
  const safeWidth = Math.max(1, Number(width || 0))
  const safeHeight = Math.max(1, Number(height || 0))
  const nextWidth = Math.max(80, Math.min(safeWidth, Number(box.width || 0)))
  const nextHeight = Math.max(80, Math.min(safeHeight, Number(box.height || 0)))
  return {
    x: Math.max(0, Math.min(Math.max(0, safeWidth - nextWidth), Number(box.x || 0))),
    y: Math.max(0, Math.min(Math.max(0, safeHeight - nextHeight), Number(box.y || 0))),
    width: nextWidth,
    height: nextHeight
  }
}

function expandDetectionCrop(box, width, height, padRatio) {
  const ratio = Number(padRatio || 0.22)
  const padX = Math.max(24, box.width * ratio)
  const padY = Math.max(24, box.height * ratio)
  return clampViewBox({
    x: box.x1 - padX,
    y: box.y1 - padY,
    width: box.width + padX * 2,
    height: box.height + padY * 2
  }, width, height)
}

function collectMoleDetectionCandidates(meta) {
  const mole = meta && meta.mole ? meta.mole : {}
  const directDetections = Array.isArray(mole.detections) ? mole.detections : []
  const overlayDetections = Array.isArray(mole.focusOverlays)
    ? mole.focusOverlays.map((item, index) => ({
      id: normalizeText(item && item.id) || `overlay_${index + 1}`,
      label: normalizeText(item && item.title) || `目标${index + 1}`,
      bbox: Array.isArray(item && item.bbox) ? item.bbox : [],
      cropBbox: Array.isArray(item && item.cropBbox) ? item.cropBbox : []
    })).filter(item => Array.isArray(item.bbox) && item.bbox.length === 4)
    : []
  return directDetections.length ? directDetections : overlayDetections
}

function getMoleImageSize(meta, renderedAsset) {
  const mole = meta && meta.mole ? meta.mole : {}
  const face = meta && meta.face ? meta.face : {}
  const moleSize = mole.imageSize && typeof mole.imageSize === 'object' ? mole.imageSize : {}
  const faceSize = face.imageSize && typeof face.imageSize === 'object' ? face.imageSize : {}
  const raw = renderedAsset && renderedAsset.raw ? renderedAsset.raw : {}
  return {
    width: Number(moleSize.width || faceSize.width || raw.width || raw.imageWidth || 0),
    height: Number(moleSize.height || faceSize.height || raw.height || raw.imageHeight || 0)
  }
}

function buildMoleOverviewPreviewCard(meta, source, renderedAsset) {
  const detections = collectMoleDetectionCandidates(meta)
  const previewSource = source || renderedAsset && renderedAsset.image || ''
  const size = getMoleImageSize(meta, renderedAsset)
  const width = Number(size.width || 1)
  const height = Number(size.height || 1)
  if (!previewSource) {
    return null
  }
  const boxes = detections.map((item, index) => {
    const box = normalizeDetectionBbox(item && item.bbox, width, height)
    if (!box) {
      return null
    }
    return {
      style: [
        `left:${box.x1 / width * 100}%`,
        `top:${box.y1 / height * 100}%`,
        `width:${box.width / width * 100}%`,
        `height:${box.height / height * 100}%`
      ].join(';') + ';',
      label: normalizeText(item && item.label) || `目标${index + 1}`
    }
  }).filter(Boolean)
  return {
    source: previewSource,
    frameStyle: `padding-top:${height / width * 100}%;`,
    imageStyle: 'width:100%;height:100%;left:0;top:0;',
    width,
    height,
    points: [],
    boxes
  }
}

function buildMoleFocusCardsFromDetections(meta, source, renderedAsset) {
  const detections = collectMoleDetectionCandidates(meta)
  const size = getMoleImageSize(meta, renderedAsset)
  const width = Number(size.width || 0)
  const height = Number(size.height || 0)
  if (!source || width <= 0 || height <= 0 || !detections.length) {
    return []
  }
  return detections.map((item, index) => {
    const box = normalizeDetectionBbox(item && item.bbox, width, height)
    const cropSource = normalizeDetectionBbox(item && item.cropBbox, width, height) || box
    if (!box || !cropSource) {
      return null
    }
    const crop = expandDetectionCrop(cropSource, width, height, 0.22)
    const label = normalizeText(item && item.label) || `目标${index + 1}`
    return {
      key: `mole_focus_${index + 1}`,
      title: `痣局部命中图${index + 1}`,
      refs: [],
      summary: normalizeText(item && (item.summary || item.note || item.desc)) || DEFAULT_MOLE_FOCUS_NOTE,
      source,
      frameStyle: `padding-top:${crop.height / crop.width * 100}%;`,
      imageStyle: [
        `width:${width / crop.width * 100}%`,
        `height:${height / crop.height * 100}%`,
        `left:${-crop.x / crop.width * 100}%`,
        `top:${-crop.y / crop.height * 100}%`
      ].join(';') + ';',
      points: [],
      boxes: [
        {
          style: [
            `left:${(box.x1 - crop.x) / crop.width * 100}%`,
            `top:${(box.y1 - crop.y) / crop.height * 100}%`,
            `width:${box.width / crop.width * 100}%`,
            `height:${box.height / crop.height * 100}%`
          ].join(';') + ';',
          label
        }
      ]
    }
  }).filter(Boolean)
}

function buildPreviewCard(source, raw) {
  if (!source) {
    return null
  }
  const width = Number(raw && (raw.width || raw.imageWidth) || 0)
  const height = Number(raw && (raw.height || raw.imageHeight) || 0)
  return {
    source,
    frameStyle: `padding-top:${width > 0 && height > 0 ? height / width * 100 : 100}%;`,
    imageStyle: 'width:100%;height:100%;left:0;top:0;',
    points: [],
    boxes: []
  }
}

function buildFocusCardsFromRenderedList(meta, key, fallbackTitle) {
  const cards = getRenderedImages(meta)[key]
  if (!Array.isArray(cards)) {
    return []
  }
  return cards.map((item, index) => {
    const source = findImageValue(item, 0)
    if (!source) {
      return null
    }
    return {
      key: `${key}_${index}`,
      title: normalizeText(item && item.title) || `${fallbackTitle}${index + 1}`,
      summary: normalizeText(item && (item.summary || item.note || item.desc)) || '点击图片可查看局部细节。',
      source,
      frameStyle: buildPreviewCard(source, item).frameStyle,
      imageStyle: 'width:100%;height:100%;left:0;top:0;',
      points: [],
      boxes: []
    }
  }).filter(Boolean)
}

function buildFocusCardsFromMetaList(list, fallbackTitle) {
  if (!Array.isArray(list)) {
    return []
  }
  return list.map((item, index) => {
    const source = findImageValue(item, 0)
    if (!source) {
      return null
    }
    return {
      key: `meta_focus_${index + 1}`,
      title: normalizeText(item && item.title) || `${fallbackTitle || '局部图'}${index + 1}`,
      summary: normalizeText(item && (item.summary || item.note || item.desc || item.content)) || '点击图片可查看局部细节。',
      source,
      frameStyle: buildPreviewCard(source, item).frameStyle,
      imageStyle: 'width:100%;height:100%;left:0;top:0;',
      points: [],
      boxes: []
    }
  }).filter(Boolean)
}

function buildMoleFocusCards(meta, source, renderedAsset) {
  const renderedCards = buildFocusCardsFromRenderedList(meta, 'moleFocusCards', '痣局部命中图')
  if (renderedCards.length) {
    return renderedCards
  }
  const mole = meta && meta.mole ? meta.mole : {}
  const metaCards = buildFocusCardsFromMetaList(mole.focusCards, '痣局部命中图')
  if (metaCards.length) {
    return metaCards
  }
  return buildMoleFocusCardsFromDetections(meta, source, renderedAsset)
}

function hasMoleDetection(meta) {
  const mole = meta && meta.mole ? meta.mole : {}
  const renderedImages = getRenderedImages(meta)
  const renderedFocusCards = Array.isArray(renderedImages.moleFocusCards) ? renderedImages.moleFocusCards : []
  if (Number(mole.detectionCount || 0) > 0) {
    return true
  }
  if (Array.isArray(mole.detections) && mole.detections.length) {
    return true
  }
  if (Array.isArray(mole.focusOverlays) && mole.focusOverlays.length) {
    return true
  }
  if (Array.isArray(mole.focusCards) && mole.focusCards.length) {
    return true
  }
  return renderedFocusCards.length > 0
}

function isTechnicalMetaText(text) {
  const value = normalizeText(text)
  if (!value) {
    return false
  }
  if (/^(low|medium|high|critical)$/i.test(value)) {
    return true
  }
  if (/^[a-z][a-z0-9_-]*$/i.test(value) && /[_-]/.test(value)) {
    return true
  }
  return /^[a-z]+$/i.test(value)
}

function getDisplayMetaText(text) {
  const value = normalizeText(text)
  return isTechnicalMetaText(value) ? '' : value
}

function normalizeBlock(source, fallbackTitle) {
  const item = source && typeof source === 'object' ? source : {}
  const consult = Array.isArray(item.suggestedProjects) && item.suggestedProjects.length
    ? item.suggestedProjects.join('、')
    : normalizeText(item.consult || item.suggestion || '')
  const evidence = Array.isArray(item.evidence) ? item.evidence.join('；') : normalizeText(item.evidence || '')
  return {
    level: getDisplayMetaText(item.priority || item.level || ''),
    label: getDisplayMetaText(item.code || item.label || ''),
    title: normalizeText(item.title || item.name || fallbackTitle || '说明'),
    desc: normalizeText(item.summary || item.desc || item.content || item.reading || item.note || ''),
    refs: normalizeText(item.refs || ''),
    consult,
    tip: normalizeText(item.caution || item.tip || evidence || '')
  }
}

function buildBlocksFromList(list, fallbackTitle) {
  return (Array.isArray(list) ? list : [])
    .map(item => normalizeBlock(item, fallbackTitle))
    .filter(item => item.title || item.desc || item.refs || item.consult || item.tip)
}

function getAnalysisSectionContent(meta, key) {
  const sections = Array.isArray(meta && meta.analysisSections) ? meta.analysisSections : []
  const target = sections.find(item => normalizeText(item && item.key) === key)
  return normalizeText(target && (target.content || target.summary || target.desc))
}

function buildMoleBlocks(meta, recognized, focusCount, fallbackText) {
  const mole = meta && meta.mole ? meta.mole : {}
  const blocks = []
  const summary = normalizeText(
    mole.summary ||
    mole.readingSummary ||
    getAnalysisSectionContent(meta, 'recognitionJudgment') ||
    fallbackText
  )
  blocks.push({
    title: '识别判断',
    desc: summary || (recognized ? '已识别到痣目标，请结合局部图继续查看边界、颜色和周边皮肤状态。' : '未识别到痣目标。'),
    refs: '',
    consult: '',
    tip: ''
  })
  buildBlocksFromList(mole.readings, '痣相说明').forEach(item => blocks.push(item))
  if (focusCount) {
    blocks.push({
      title: '局部命中图',
      desc: `下方 ${focusCount} 张局部图来自本轮痣识别结果，可继续观察边界、颜色和周边皮肤状态。`,
      refs: '',
      consult: '',
      tip: ''
    })
  }
  return blocks.filter(item => item.desc || item.refs || item.consult || item.tip)
}

function attachFocusCardsToLastBlock(blocks, focusCards) {
  const nextBlocks = Array.isArray(blocks) ? blocks.map(item => Object.assign({}, item)) : []
  if (!nextBlocks.length || !Array.isArray(focusCards) || !focusCards.length) {
    return nextBlocks
  }
  nextBlocks[nextBlocks.length - 1] = Object.assign({}, nextBlocks[nextBlocks.length - 1], {
    focusCards,
    images: []
  })
  return nextBlocks
}

function buildSkinBlocks(meta) {
  const appearance = meta && meta.appearance ? meta.appearance : {}
  const concerns = buildBlocksFromList(appearance.concerns, '皮肤管理建议')
  if (concerns.length) {
    return concerns
  }
  const skinText = getAnalysisSectionContent(meta, 'skin') || normalizeText(appearance.summary || appearance.skinSummary)
  return skinText ? [{
    title: '皮肤管理建议',
    desc: skinText,
    refs: '',
    consult: '',
    tip: ''
  }] : []
}

function buildAppearanceBlocks(meta, overallSections) {
  const appearance = meta && meta.appearance ? meta.appearance : {}
  const recommendationBlocks = buildBlocksFromList(appearance.recommendations, '医美建议')
  if (recommendationBlocks.length) {
    return recommendationBlocks
  }
  const concernBlocks = buildBlocksFromList(appearance.concerns, '面部关注点')
  if (concernBlocks.length) {
    return concernBlocks
  }
  return (overallSections || []).map(item => ({
    title: item.title,
    desc: item.content,
    refs: '',
    consult: '',
    tip: '',
    focusCards: []
  })).filter(item => item.desc)
}

function buildAppearanceBlocksWithFocus(meta, source, overallSections) {
  const appearance = meta && meta.appearance ? meta.appearance : {}
  const recommendations = Array.isArray(appearance.recommendations) ? appearance.recommendations : []
  const blocks = recommendations.map(item => {
    const block = normalizeBlock(item, '医美建议')
    return Object.assign({}, block, {
      label: block.label || '医美建议',
      focusCards: [],
      images: []
    })
  }).filter(item => item.title || item.desc || item.focusCards.length)
  if (blocks.length) {
    return blocks
  }
  const fallbackBlocks = buildAppearanceBlocks(meta, overallSections)
  return fallbackBlocks.map(item => Object.assign({}, item, {
    focusCards: [],
    images: []
  }))
}

function createDetailFromSection(section) {
  const source = section || {}
  const image = source.src || source.image || ''
  const previewCard = source.previewCard &&
    source.previewCard.source &&
    (
      Array.isArray(source.previewCard.points) && source.previewCard.points.length ||
      Array.isArray(source.previewCard.boxes) && source.previewCard.boxes.length
    )
    ? source.previewCard
    : null
  return {
    key: source.key || '',
    title: source.title || '',
    modalTitle: source.modalTitle || source.title || '',
    modalIntro: source.modalIntro || source.note || '',
    image,
    previewCard,
    focusTitle: source.focusTitle || (source.key === 'mole' ? '痣局部放大图' : '美容局部放大图'),
    focusCards: Array.isArray(source.focusCards) ? source.focusCards : [],
    blocks: Array.isArray(source.blocks) && source.blocks.length
      ? source.blocks
      : [
        {
          title: source.title || '说明',
          desc: source.note || '',
          refs: '',
          consult: '',
          tip: ''
        }
      ]
  }
}

function normalizeDetailShape(detail) {
  const next = detail && typeof detail === 'object' ? detail : {}
  const previewCard = next.previewCard &&
    next.previewCard.source &&
    (
      Array.isArray(next.previewCard.points) && next.previewCard.points.length ||
      Array.isArray(next.previewCard.boxes) && next.previewCard.boxes.length
    )
    ? next.previewCard
    : null
  return Object.assign({}, next, {
    previewCard,
    focusCards: Array.isArray(next.focusCards)
      ? next.focusCards.filter(item => item && item.source)
      : [],
    blocks: Array.isArray(next.blocks) ? next.blocks : []
  })
}

function prepareDetailModalData(detail) {
  const nextDetail = normalizeDetailShape(JSON.parse(JSON.stringify(detail || {})))
  const tasks = []
  const queueField = (target, field) => {
    if (!target || !target[field]) {
      return
    }
    tasks.push(resolveBase64Image(target[field]).then(result => {
      target[field] = result || target[field]
    }))
  }

  queueField(nextDetail, 'image')
  queueField(nextDetail.previewCard, 'source')
  ;(Array.isArray(nextDetail.focusCards) ? nextDetail.focusCards : []).forEach(card => {
    queueField(card, 'source')
  })
  ;(Array.isArray(nextDetail.blocks) ? nextDetail.blocks : []).forEach(block => {
    ;(Array.isArray(block.focusCards) ? block.focusCards : []).forEach(card => {
      queueField(card, 'source')
    })
    if (Array.isArray(block.images)) {
      block.images.forEach((image, index) => {
        if (!image) {
          return
        }
        tasks.push(resolveBase64Image(image).then(result => {
          block.images[index] = result || image
        }))
      })
    }
  })

  return Promise.all(tasks).then(() => normalizeDetailShape(nextDetail))
}

function splitReplySections(replyText) {
  const text = normalizeText(replyText)
  if (!text) {
    return []
  }
  const positions = REPORT_SECTION_TITLES.map((title, index) => {
    const reg = new RegExp(`(?:^|\\n)\\s*${index + 1}[\\.、．]?\\s*${title}\\s*[：:]?\\s*`)
    const match = text.match(reg)
    return match ? {
      title,
      start: match.index,
      contentStart: match.index + match[0].length
    } : null
  }).filter(Boolean).sort((a, b) => a.start - b.start)

  if (!positions.length) {
    return text.split(/\n+/).map(item => item.trim()).filter(Boolean).slice(0, 4)
  }

  return positions.map((item, index) => {
    const end = index + 1 < positions.length ? positions[index + 1].start : text.length
    return text.slice(item.contentStart, end).trim()
  }).filter(Boolean)
}

function buildOverallSections(meta, replyText) {
  const sections = Array.isArray(meta && meta.analysisSections) ? meta.analysisSections : []
  const normalized = sections.map((item, index) => {
    const key = normalizeText(item && item.key)
    const rawTitle = normalizeText(item && (item.title || item.name || item.label))
    let title = rawTitle || H5_SECTION_TITLES[index] || `第${index + 1}段`
    if (key === 'recognitionJudgment') title = H5_SECTION_TITLES[0]
    if (key === 'treatmentPlan') title = H5_SECTION_TITLES[1]
    if (key === 'lifeAdvice') title = H5_SECTION_TITLES[2]
    if (key === 'predictionAdvice') title = H5_SECTION_TITLES[3]
    const content = normalizeText(item && (item.content || item.summary || item.desc))
    return {
      index: index + 1,
      key,
      title,
      content
    }
  }).filter(item => item.content && item.title !== '治疗处方' && item.key !== 'treatmentPrescription')

  if (normalized.length) {
    return normalized.map((item, index) => ({
      index: index + 1,
      title: item.title,
      content: item.content
    }))
  }

  return splitReplySections(replyText).map((content, index) => ({
    index: index + 1,
    title: H5_SECTION_TITLES[index] || REPORT_SECTION_TITLES[index] || `分析${index + 1}`,
    content
  }))
}

function buildQuickQuestionsFromMeta(meta, normalized) {
  const list = Array.isArray(normalized && normalized.followups)
    ? normalized.followups
    : Array.isArray(meta && meta.followupQuestions)
      ? meta.followupQuestions
      : []
  const backendQuestions = list.map(item => normalizeText(item)).filter(item => item && !/痣|\b(?:moles?|nevus|nevi)\b/i.test(item))
  if (backendQuestions.length) {
    return backendQuestions.slice(0, 3)
  }
  const questions = []
  const hasAppearance = !!(meta && (meta.face || meta.appearance || meta.faceVisionAnalysis)) || !!(normalized && normalized.faceVisionAnalysis)
  if (hasAppearance) {
    questions.push('我的面部重点改善方向是什么？')
  }
  questions.push('日常护理应该先做哪几件事？')
  return questions.slice(0, 3)
}

function buildMobileAnalysisVisual(sourceImage, vision) {
  if (!vision || typeof vision !== 'object') return null
  const hasHiddenIssues = (vision.issues || []).some(item => !isFaceConcernIssue(item))
  const overlay = sourceImage && hasHiddenIssues ? '' : wrapImage(vision.overlayImageBase64)
  let previewCard = buildFaceVisionPreviewCard(sourceImage, vision)
  // 横向合成图只把左侧照片放入手机画面，问题名称由下面的原生文字展示。
  if (overlay) {
    const size = vision.imageSize || {}
    const overlaySize = vision.overlayImageSize || {}
    const width = Number(size.width || 0)
    const height = Number(size.height || 0)
    const fullWidth = Number(overlaySize.width || 0)
    const fullHeight = Number(overlaySize.height || 0)
    if (width > 0 && height > 0 && fullWidth >= width && fullHeight > 0) {
      previewCard = buildFaceVisionPreviewCard(overlay, vision)
      previewCard.imageStyle = [
        `width:${Number((fullWidth / width * 100).toFixed(4))}%`,
        `height:${Number((fullHeight / height * 100).toFixed(4))}%`,
        'left:0',
        'top:0'
      ].join(';') + ';'
    } else if (!previewCard) {
      previewCard = buildPreviewCard(overlay, overlaySize)
    }
  }
  if (!previewCard) return null
  return {
    title: '面部分析图',
    note: buildFaceVisionIssueList(vision).length ? '图中序号对应下方问题和解决方案，点击图片可放大。'
      : vision.status === 'failed' ? '本次图像识别未完成。' : '本次照片暂未发现有充分图像依据的明显面部问题。',
    previewCard,
    previewImage: overlay || sourceImage,
    issues: buildFaceVisionIssueList(vision),
    summary: normalizeText(vision.summary),
    error: vision.status === 'failed' ? normalizeText(vision.error) || '本次图像识别未完成，请重新上传后再试。' : ''
  }
}

function selectFollowupVisual(report, question) {
  if (!report) return null
  return report.mobileVisual || null
}

function selectFollowupAttachment(report, question) {
  const visual = selectFollowupVisual(report, question)
  if (!visual) return null
  if (report && report.faceVisionIssueList && report.faceVisionIssueList.length) {
    return Object.assign({}, visual, {
      openingSummary: report.openingSummary || report.faceVisionSummary || '',
      faceVisionIssueList: report.faceVisionIssueList
    })
  }
  return visual
}

function buildDiagnosisReport(normalized, localImage) {
  const meta = normalized && normalized.meta ? normalized.meta : {}
  // 接口调整：优先从 meta.faceVisionAnalysis 读取历史结果（新协议）
  const faceVisionAnalysis = (meta && meta.faceVisionAnalysis) ||
    (normalized && normalized.faceVisionAnalysis) ||
    (normalized && normalized.raw && normalized.raw.faceVisionAnalysis) ||
    null
  const reply = coalesce(normalized && normalized.reply, normalized && normalized.message) || buildReplyText(normalized)
  const sourceImage = getOriginalFaceImage(meta, localImage)
  const faceVisionOverlayImage = wrapImage(faceVisionAnalysis && faceVisionAnalysis.overlayImageBase64)
  const faceOverview = getRenderedAsset(meta, 'faceOverview', '面部问题图')
  const overallSections = buildOverallSections(meta, reply)
  const faceVisionPreviewCard = faceVisionOverlayImage
    ? buildPreviewCard(faceVisionOverlayImage, faceVisionAnalysis.overlayImageSize)
    : buildFaceVisionPreviewCard(sourceImage, faceVisionAnalysis)
  const facePreviewCard = faceVisionPreviewCard || (faceOverview ? buildPreviewCard(faceOverview.image, faceOverview.raw) : null)
  const faceVisionBlocks = buildFaceVisionBlocks(faceVisionAnalysis)
  const faceVisionIssueList = buildFaceVisionIssueList(faceVisionAnalysis)
  const noFaceProblems = !!faceVisionAnalysis && faceVisionAnalysis.status === 'completed' && !faceVisionIssueList.length
  const faceVisionCaveats = Array.isArray(faceVisionAnalysis && faceVisionAnalysis.caveats)
    ? faceVisionAnalysis.caveats.map(normalizeText).filter(Boolean)
    : []
  const faceVisionDisclaimer = normalizeText(faceVisionAnalysis && faceVisionAnalysis.disclaimer)
  const faceVisionSummary = normalizeText(faceVisionAnalysis && faceVisionAnalysis.summary) ||
    normalizeText(meta.faceConsultResult && meta.faceConsultResult.summary) || normalizeText(meta.summary)
  const mobileVisual = buildMobileAnalysisVisual(sourceImage, faceVisionAnalysis)
  const imageEchoList = []

  if (faceVisionOverlayImage) {
    imageEchoList.push({
      title: '面部问题图',
      image: faceVisionOverlayImage,
      desc: '点击图片可放大查看识别标注。',
      action: 'preview',
      displayFullImage: true
    })
  } else {
    if (sourceImage) {
      imageEchoList.push({
        title: '原图',
        image: sourceImage,
        desc: '当前会话用于分析的原始图片。',
        action: 'modal'
      })
    }
    if (faceOverview || faceVisionAnalysis) {
      imageEchoList.push({
        title: '点击查看面部问题',
        sectionKey: 'aesthetic',
        image: sourceImage || faceOverview && faceOverview.image,
        previewCard: facePreviewCard,
        desc: faceOverview && faceOverview.desc || (faceVisionAnalysis && faceVisionAnalysis.status === 'failed'
          ? `视觉分析失败：${normalizeText(faceVisionAnalysis.error) || '请稍后重试。'}`
          : '下面是详细的面部外观观察结果，可继续查看关注点和咨询方向。'),
        action: 'toggle-drilldown'
      })
    } else if (facePreviewCard) {
      imageEchoList.push({
        title: '点击查看面部问题',
        sectionKey: 'aesthetic',
        image: sourceImage,
        previewCard: facePreviewCard,
        desc: '下面是详细的分析图，已根据本次接口返回的视觉关注框生成面部问题说明。',
        action: 'toggle-drilldown'
      })
    }
  }

  const visualDetailSections = []
  if (sourceImage) {
    const skinBlocks = buildSkinBlocks(meta)
    visualDetailSections.push({
      key: 'skin',
      eyebrow: 'ORIGINAL',
      title: '皮肤管理图',
      modalTitle: '皮肤管理建议',
      modalIntro: '这里聚焦日常护理、当前处理方向和后续观察建议，帮助先从皮肤管理层面看整体状态。',
      src: sourceImage,
      note: skinBlocks[0] && skinBlocks[0].desc || '这张图主要用于观察整体面部轮廓、五官比例和皮肤基础状态。',
      blocks: skinBlocks.length ? skinBlocks : [
        {
          title: '皮肤管理建议',
          desc: '当前接口未返回独立皮肤管理建议，先展示原图用于对照整体状态。',
          refs: '',
          consult: '',
          tip: ''
        }
      ]
    })
  }
  if (faceOverview || faceVisionAnalysis || sourceImage) {
    const appearanceBlocks = faceVisionBlocks.length
      ? faceVisionBlocks
      : buildAppearanceBlocksWithFocus(meta, sourceImage, overallSections)
    visualDetailSections.push({
      key: 'aesthetic',
      eyebrow: 'AESTHETIC',
      title: '面部问题图',
      modalTitle: '面部问题图与医美建议联动',
      modalIntro: '这里聚焦本轮医美建议，便于对照图像查看重点区域。',
      src: faceVisionOverlayImage || sourceImage || faceOverview && faceOverview.image,
      previewCard: facePreviewCard,
      note: faceOverview && faceOverview.desc || appearanceBlocks[0] && appearanceBlocks[0].desc || '这里用于对照面部外观观察结果和咨询方向。',
      focusCards: [],
      blocks: appearanceBlocks
    })
  }

  const overallIntro = normalizeText(
    meta.overallSummary ||
    meta.overallIntro ||
    meta.summary ||
    meta.faceSummary
  ) || reply

  return {
    title: '面部美学智能体',
    subtitle: '整体分析、视觉关注框和后续追问都会沿用当前图片结果展示。',
    overallIntro,
    overallSections: noFaceProblems ? [] : overallSections,
    imageEchoList,
    imageEchoScrollLeft: 0,
    faceVisionIssueList,
    noFaceProblems,
    faceVisionCaveats,
    faceVisionDisclaimer,
    faceVisionSummary,
    openingSummary: noFaceProblems ? '本次照片暂未发现有充分图像依据的明显面部问题，日常保持温和清洁、保湿和防晒即可。'
      : faceVisionSummary || normalizeText(meta.faceConsultResult && meta.faceConsultResult.summary),
    mobileVisual,
    visualDetailSections: noFaceProblems ? [] : visualDetailSections,
    showVisualDrilldown: false,
    activeDetailImageIndex: 0,
    activeEchoCardIndex: imageEchoList.length ? 0 : -1,
    quickQuestions: buildQuickQuestionsFromMeta(meta, normalized)
  }
}

function getRestoredMessageTime(item, index) {
  const rawTime = item && (item.createdAt || item.updatedAt || item.time)
  const numericTime = Number(rawTime)
  if (!Number.isNaN(numericTime) && numericTime > 1000000000) {
    return numericTime + index
  }
  const parsed = rawTime ? Date.parse(rawTime) : NaN
  return Number.isNaN(parsed) ? Date.now() + index : parsed + index
}

function getServerMessageText(item) {
  return coalesce(
    item && item.reply,
    item && item.content,
    item && item.message,
    item && item.text
  )
}

function stripUploadedImageBlock(text) {
  const value = String(text || '')
  const marker = '[上传图片]'
  const markerIndex = value.indexOf(marker)
  return (markerIndex >= 0 ? value.slice(0, markerIndex) : value).trim()
}

function parseUploadedImageNotes(text) {
  const value = String(text || '')
  const marker = '[上传图片]'
  const markerIndex = value.indexOf(marker)
  if (markerIndex < 0) {
    return []
  }
  return value
    .slice(markerIndex + marker.length)
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line.indexOf('- ') === 0)
    .map(line => line.slice(2).trim())
    .filter(Boolean)
    .slice(0, 8)
}

function buildRestoredUserImages(item, text) {
  const uploadedImages = Array.isArray(item && item.uploadedImages)
    ? item.uploadedImages
    : []
  const fromServer = uploadedImages
    .map((image, index) => {
      const src = findImageValue(image, 0)
      return {
        title: normalizeText(image && (image.title || image.name)) || `历史上传图片${index + 1}`,
        src,
        note: normalizeText(image && (image.relativePath || image.fileName || image.note))
      }
    })
    .filter(image => image.src)

  if (fromServer.length) {
    return fromServer
  }

  return parseUploadedImageNotes(text).map((note, index) => ({
    title: `历史上传图片${index + 1}`,
    src: '',
    note
  }))
}

function shouldBuildRestoredReport(meta) {
  if (!meta || typeof meta !== 'object') {
    return false
  }
  return !!(
    meta.analysisSections ||
    meta.renderedImages ||
    meta.face ||
    meta.faceVisionAnalysis ||
    meta.faceConsultResult ||
    meta.type === 'face_consult_result' ||
    meta.appearance ||
    meta.mole ||
    meta.overallSummary ||
    meta.overallIntro ||
    meta.faceSummary ||
    meta.summary
  )
}

function getRecentRestorableMessages(messages) {
  const list = Array.isArray(messages) ? messages : []
  if (list.length <= HISTORY_RESTORE_MESSAGE_LIMIT) {
    return list
  }
  const startIndex = list.length - HISTORY_RESTORE_MESSAGE_LIMIT
  const latestReportIndex = findLatestReportMessageIndex(list)
  if (latestReportIndex < 0 || latestReportIndex >= startIndex) {
    return list.slice(startIndex)
  }
  return [list[latestReportIndex]].concat(
    list.slice(list.length - (HISTORY_RESTORE_MESSAGE_LIMIT - 1))
  )
}

function findLatestRestoredImageValue(messages) {
  const list = Array.isArray(messages) ? messages : []
  for (let index = list.length - 1; index >= 0; index -= 1) {
    const item = list[index] || {}
    if (item.role === 'assistant') {
      continue
    }
    const images = buildRestoredUserImages(item, getServerMessageText(item))
    const image = images.find(source => source && source.src)
    if (image && image.src) {
      return image.src
    }
  }
  return ''
}

function findLatestReportMessageIndex(messages) {
  const list = Array.isArray(messages) ? messages : []
  for (let index = list.length - 1; index >= 0; index -= 1) {
    const item = list[index] || {}
    const meta = item.meta && typeof item.meta === 'object' ? item.meta : {}
    if (item.role === 'assistant' && shouldBuildRestoredReport(meta)) {
      return index
    }
  }
  return -1
}

Page({
  data: {
    imageUrl: '', // 上传的图片地址
    imageBase64: '', // 图片的base64编码
    message: '', // 用户输入的消息
    messageList: [], // 消息列表
    showWelcome: true, // 是否显示欢迎页
    isAiTyping: false, // AI是否正在输入
    hasDiagnosisProgress: false,
    isFirstImageUpload: true, // 是否是第一次上传图片
    showRealNameModal: false, // 是否显示实名弹窗
    realName: '', // 实名姓名
    realPhone: '', // 实名手机号
    privacyAgreed: false, // 隐私协议是否同意
    conversationId: '', // H5 AI 会话 ID
    showDiagnosisHistoryButton: SHOW_DIAGNOSIS_HISTORY_BUTTON,
    historyRestoreEnabled: ENABLE_DIAGNOSIS_HISTORY_RESTORE,
    isRestoringHistory: false,
    historyStatusText: '',
    cachedFaceImagePath: '',
    showDetailModal: false,
    currentDetail: null,
    showFocusPreview: false,
    focusPreviewCard: null,
  },

  onLoad(options) {
    this._diagnosisDisposed = false;
    this._diagnosisHidden = false;
    this.checkRealName();
    this.initializeDiagnosisConversation();
  },

  onShow() {
    this._diagnosisHidden = false;
    // 实名提交遇到登录拦截时，request 会跳转到登录页。返回后清理旧的加载层，
    // 如果登录已成功则自动继续刚才的实名提交，避免页面一直停留在“提交中”。
    if (this._realNameSubmitWaitingLogin) {
      const hasToken = !!wx.getStorageSync('token');
      this._realNameSubmitWaitingLogin = false;
      wx.hideLoading();
      if (hasToken && this.data.showRealNameModal) {
        wx.nextTick(() => {
          if (!this._diagnosisDisposed && this.data.showRealNameModal) this.submitRealName();
        });
      }
    }
    const task = this._diagnosisProgress;
    if (task && task.recovering) task.lastRecoveryReadAt = 0;
    if (task && (task.resourceId || task.clientMessageId)) this.pollDiagnosisProgress(task);
  },

  onHide() {
    this._diagnosisHidden = true;
    const task = this._diagnosisProgress;
    if (task) clearTimeout(task.pollTimer);
  },

  onUnload() {
    this._diagnosisDisposed = true;
    clearTimeout(this._focusPreviewSyncTimer);
    this.stopDiagnosisProgress();
  },

  isCurrentDiagnosisProgress(task) {
    return this._diagnosisProgress === task && !this._diagnosisDisposed &&
      task.generation === (this._conversationGeneration || 0);
  },

  beginDiagnosisProgress() {
    this.stopDiagnosisProgress();
    const task = {
      index: this.data.messageList.length,
      startedAt: Date.now(), generation: this._conversationGeneration || 0,
      revision: -1, resourceId: '', conversationId: '', polling: false
    };
    this._diagnosisProgress = task;
    const lastMessage = this.data.messageList[task.index - 1];
    const messageTime = Math.max(task.startedAt, (Number(lastMessage && lastMessage.time) || 0) + 1);
    this.setData({
      hasDiagnosisProgress: true,
      messageList: [...this.data.messageList, {
        type: 'ai', content: '', time: messageTime,
        progress: { stageLabel: '准备照片', stageMessage: '正在准备本次分析', elapsedText: '已用 0 秒', sections: [], reply: '', followupQuestions: [] }
      }]
    });
    task.clock = setInterval(() => {
      if (this.isCurrentDiagnosisProgress(task) && !this._diagnosisHidden && !task.reportReady) {
        this.setData({ [`messageList[${task.index}].progress.elapsedText`]: `已用 ${Math.floor((Date.now() - task.startedAt) / 1000)} 秒` });
      }
    }, 1000);
    return task;
  },

  stopDiagnosisProgress() {
    const task = this._diagnosisProgress;
    if (task) { clearTimeout(task.pollTimer); clearInterval(task.clock); }
    this._diagnosisProgress = null;
    if (!this._diagnosisDisposed) this.setData({ hasDiagnosisProgress: false });
  },

  updateDiagnosisProgress(task, patch) {
    if (!this.isCurrentDiagnosisProgress(task)) return;
    const message = this.data.messageList[task.index];
    if (!message || !message.progress) return;
    const progress = Object.assign({}, message.progress, patch);
    ['stageLabel', 'stageMessage', 'connectionNote', 'reply'].forEach(key => {
      progress[key] = formatAssistantText(progress[key]);
    });
    progress.replyHtml = this.formatMessageContent(progress.reply || '');
    progress.sections = (progress.sections || []).map(section => Object.assign({}, section, {
      title: formatAssistantText(section.title), content: formatAssistantText(section.content),
      contentHtml: this.formatMessageContent(section.content || '')
    }));
    progress.followupQuestions = (progress.followupQuestions || []).map(formatAssistantText);
    this.setData({ [`messageList[${task.index}].progress`]: progress });
  },

  resumeDiagnosisAfterDisconnect(task, error) {
    const message = String(error && (error.errMsg || error.message) || '');
    if (!this.isCurrentDiagnosisProgress(task) || !task.submitted || !task.conversationId ||
        (error && error.statusCode) || !/request:fail|network|net::|timeout|timed out|abort|网络|断网|连接中断/i.test(message)) return false;
    task.recovering = true;
    task.recoveryStartedAt = task.recoveryStartedAt || Date.now();
    task.lastRecoveryReadAt = 0;
    this.setData({ isAiTyping: true });
    this.updateDiagnosisProgress(task, {
      failed: false, stageLabel: '正在恢复分析连接',
      stageMessage: '连接已断开，正在查询本次处理进度和结果，无需重复提交。',
      connectionNote: this._diagnosisHidden ? '返回小程序后会自动继续获取结果。' : '正在重新连接，请稍候。'
    });
    if (!this._diagnosisHidden) this.pollDiagnosisProgress(task);
    return true;
  },

  async completeDiagnosisProgress(normalized, appendReport, task) {
    if (!this.isCurrentDiagnosisProgress(task) || task.finalizing) return false;
    task.finalizing = true;
    try {
      await this.finishOpenAiReply(normalized, appendReport, task);
      if (this.isCurrentDiagnosisProgress(task)) this.stopDiagnosisProgress();
      return true;
    } finally {
      task.finalizing = false;
    }
  },

  async recoverDiagnosisResult(task, checkCompleted) {
    if ((!task.recovering && !checkCompleted) || task.finalizing || !miniappOpenApi.getConversation) return false;
    const now = Date.now();
    if (task.lastRecoveryReadAt && now - task.lastRecoveryReadAt < 5000) return false;
    task.lastRecoveryReadAt = now;
    const snapshot = await miniappOpenApi.getConversation(task.conversationId, { timeout: 15000 });
    if (!this.isCurrentDiagnosisProgress(task) || this._diagnosisHidden || task.finalizing) return false;
    const messages = (Array.isArray(snapshot && snapshot.messages) ? snapshot.messages : [])
      .map(item => mergeHistoryDiagnosisMeta(item, snapshot));
    const requestId = task.requestId || task.clientMessageId;
    let result = requestId && messages.find(item => item.role === 'assistant' && item.meta && item.meta.clientMessageId === requestId);
    const userIndex = requestId ? messages.findIndex(item => item.role === 'user' && item.meta && item.meta.clientMessageId === requestId) : -1;
    if (!result && userIndex >= 0) {
      for (let index = userIndex + 1; index < messages.length; index++) {
        const item = messages[index];
        if (item.role === 'user') {
          if (item.meta && item.meta.clientMessageId === requestId) continue;
          break;
        }
        if (item.role === 'assistant') {
          const meta = item.meta || {};
          if (meta.clientMessageId && meta.clientMessageId !== requestId) continue;
          const ids = meta.analysisResourceIds || meta.resourceIds || [];
          if (task.resourceId && ids.length && ids.indexOf(task.resourceId) < 0) continue;
          result = item; break;
        }
      }
    }
    // Older server versions identify completed image reports by this upload's resource ID.
    if (!result && userIndex < 0 && task.resourceId) {
      result = messages.find(item => {
        const meta = item.meta || {};
        const ids = meta.analysisResourceIds || meta.resourceIds || [];
        return item.role === 'assistant' && !meta.followupMode && ids.indexOf(task.resourceId) >= 0 && shouldBuildRestoredReport(meta);
      });
    }
    if (!result) return false;
    const normalized = normalizeMessageResponse(Object.assign({}, result, {
      reply: getServerMessageText(result), conversationId: task.conversationId
    }), task.conversationId);
    return this.completeDiagnosisProgress(normalized,
      Boolean(task.appendReport && result.connected !== false && shouldBuildRestoredReport(normalized.meta)), task);
  },

  async pollDiagnosisProgress(task) {
    clearTimeout(task.pollTimer);
    if (!this.isCurrentDiagnosisProgress(task) || this._diagnosisHidden || task.polling || (!task.resourceId && !task.clientMessageId)) return;
    task.polling = true;
    try {
      const response = await miniappOpenApi.getConversationWorkflow(task.conversationId);
      if (!this.isCurrentDiagnosisProgress(task) || this._diagnosisHidden) return;
      const payload = response && response.workflow && response.workflow.payload;
      const ids = payload && (payload.analysisResourceIds || payload.resourceIds) || [];
      const matches = payload && (task.clientMessageId
        ? payload.clientMessageId === task.clientMessageId : ids.indexOf(task.resourceId) >= 0);
      if (matches) task.workflowSeen = true;
      const finished = response && response.workflow && (response.workflow.status === 'idle' || payload && payload.stage === 'done');
      const checkCompleted = task.submitted && ((task.workflowSeen && finished) || Date.now() - task.startedAt >= 120000);
      if (await this.recoverDiagnosisResult(task, checkCompleted)) return;
      if (!this.isCurrentDiagnosisProgress(task) || this._diagnosisHidden || task.finalizing || !matches) return;
      const preview = payload.preview || {};
      if (preview.revision === task.revision) return;
      task.revision = preview.revision;
      const labels = {
        prepare: '准备分析', cache_lookup: '检查已有分析', vision_analysis: '观察照片',
        prompt_routing: '整理分析内容', memory_recall: '回顾相关记录',
        knowledge_retrieval: '查找参考资料', llm_reply: '生成分析回复',
        enrichment: '补充摘要和后续建议', save_result: '保存报告', done: '分析完成'
      };
      const thinkingStatus = preview.qwenThinking && preview.qwenThinking.status;
      const visionStageLabel = thinkingStatus === 'completed' ? '整理照片分析'
        : thinkingStatus === 'answering' ? '生成照片分析结果' : '小慧正在观察照片';
      this.updateDiagnosisProgress(task, {
        connectionNote: '',
        stageLabel: task.clientMessageId ? (thinkingStatus === 'thinking' ? '小慧正在思考追问' : '小慧正在回答追问')
          : payload.stage === 'vision_analysis' && thinkingStatus ? visionStageLabel : labels[payload.stage] || '正在分析',
        stageMessage: payload.stageMessage || '',
        sections: (preview.sections || []).filter(section => section.content && section.key !== 'face_focus_cards' && section.key !== 'mole_detection')
          .map(section => Object.assign({}, section, { content: stripFaceLandmarkReferences(section.content) })),
        reply: stripFaceLandmarkReferences(preview.reply || ''), followupQuestions: (preview.followupQuestions || []).filter(question => !/痣|\b(?:moles?|nevus|nevi)\b/i.test(question)).map(stripFaceLandmarkReferences)
      });
      if (preview.qwenThinking) {
        const thinking = formatThinkingForDisplay(preview.qwenThinking);
        const active = !task.reportReady && thinking.status !== 'failed';
        const current = this.data.messageList[task.index];
        const contentChanged = !current.qwenThinking || current.qwenThinking.content !== thinking.content;
        this.setData({
          [`messageList[${task.index}].qwenThinking`]: thinking,
          [`messageList[${task.index}].qwenThinkingHtml`]: this.formatMessageContent(thinking.content),
          [`messageList[${task.index}].thinkingExpanded`]: task.thinkingTouched ? current.thinkingExpanded : active
        }, () => {
          if (contentChanged || !current.thinkingExpanded) this.scrollThinkingToBottom(task.index);
        });
      }
      if (preview.reportMeta && preview.reply) {
        const normalized = normalizeMessageResponse({
          reply: preview.reply, conversationId: task.conversationId,
          meta: Object.assign({}, preview.reportMeta, {
            followupQuestions: preview.followupQuestions || [],
            qwenThinking: preview.qwenThinking || preview.reportMeta.qwenThinking
          })
        }, task.conversationId);
        await this.finishOpenAiReply(normalized, Boolean(task.appendReport), task, true);
      }
    } catch (error) {
      this.updateDiagnosisProgress(task, { connectionNote: '进度连接暂时中断，正在重试；分析仍在继续。' });
    } finally {
      task.polling = false;
      if (this.isCurrentDiagnosisProgress(task) && task.recovering && !task.finalizing && !this._diagnosisHidden &&
          Date.now() - task.recoveryStartedAt > 600000) {
        this.updateDiagnosisProgress(task, { failed: true, stageLabel: '暂未获取到分析结果',
          stageMessage: '请检查网络后从历史记录查看本次结果，已返回的内容会保留。', connectionNote: '' });
        this.setData({ isAiTyping: false });
        this.stopDiagnosisProgress();
      }
      if (this.isCurrentDiagnosisProgress(task) && !this._diagnosisHidden) {
        task.pollTimer = setTimeout(() => this.pollDiagnosisProgress(task), 1200);
      }
    }
  },

  toggleDiagnosisThinking(event) {
    const index = Number(event.currentTarget.dataset.index);
    const message = this.data.messageList[index];
    if (!message) return;
    if (this._diagnosisProgress && this._diagnosisProgress.index === index) this._diagnosisProgress.thinkingTouched = true;
    this.setData({ [`messageList[${index}].thinkingExpanded`]: !message.thinkingExpanded },
      () => this.scrollThinkingToBottom(index));
  },

  scrollThinkingToBottom(index) {
    const message = this.data.messageList[index];
    if (!message || !message.thinkingExpanded || !message.qwenThinking ||
        !wx.nextTick || !wx.createSelectorQuery || this._diagnosisDisposed) return;
    const content = message.qwenThinking.content;
    wx.nextTick(() => {
      if (this._diagnosisDisposed) return;
      wx.createSelectorQuery().select(`#msg-${index} .thinking-scroll-content`).boundingClientRect(rect => {
        const current = this.data.messageList[index];
        if (!rect || !current || current.time !== message.time || !current.thinkingExpanded ||
            !current.qwenThinking || current.qwenThinking.content !== content || this._diagnosisDisposed) return;
        this.setData({ [`messageList[${index}].thinkingScrollTop`]:
          Math.max(Math.ceil(rect.height), Number(current.thinkingScrollTop || 0) + 1) });
      }).exec();
    });
  },

  async initializeDiagnosisConversation() {
    try {
      await miniappOpenApi.waitForMiniappOpenid();
      const savedConversationId = miniappOpenApi.getStoredConversationId(DIAGNOSIS_CONVERSATION_KEY);
      if (savedConversationId) {
        this.setData({
          conversationId: savedConversationId
        });
        return;
      }
      await this.createDiagnosisConversation();
    } catch (err) {
      console.warn('[diagnosis] initialize user conversation failed:', err);
    }
  },

  async createDiagnosisConversation() {
    if (this._creatingConversation) return this._creatingConversation
    const generation = this._conversationGeneration || 0
    const creation = miniappOpenApi.createConversation({
      title: miniappOpenApi.DEFAULT_CONVERSATION_TITLE
    }).then(response => {
      const conversationId = coalesce(
        response && response.conversationId,
        response && response.conversation && response.conversation.conversationId
      )
      if (!conversationId) throw new Error('创建会话失败，未返回会话标识')
      if (generation !== (this._conversationGeneration || 0)) return conversationId
      this.saveOpenConversationId(conversationId)
      return conversationId
    })
    this._creatingConversation = creation
    try {
      return await creation
    } finally {
      if (this._creatingConversation === creation) this._creatingConversation = null
    }
  },

  getOpenConversationId() {
    return this.data.conversationId || miniappOpenApi.getStoredConversationId(DIAGNOSIS_CONVERSATION_KEY) || '';
  },
  buildPersistentImagePath(sourcePath) {
    const lower = String(sourcePath || '').toLowerCase()
    let ext = '.jpg'
    if (lower.endsWith('.png')) {
      ext = '.png'
    } else if (lower.endsWith('.webp')) {
      ext = '.webp'
    } else if (lower.endsWith('.gif')) {
      ext = '.gif'
    }
    return `${wx.env.USER_DATA_PATH}/diagnosis_face_${Date.now()}${ext}`
  },
  cacheSelectedFaceImage(filePath) {
    if (!filePath) {
      return Promise.resolve('')
    }
    try {
      util.clearJsonCache('rawApiResponse')
    } catch (e) {}
    try {
      wx.removeStorageSync('miniappAnalyzeResponse')
    } catch (e) {}
    const fs = wx.getFileSystemManager()
    const saveFromPath = finalPath => new Promise(resolve => {
      const safePath = finalPath || filePath
      fs.readFile({
        filePath: safePath,
        encoding: 'base64',
        success: fileRes => {
          wx.setStorageSync('faceImagePath', safePath)
          wx.setStorageSync('faceBase64', fileRes.data)
          this.setData({
            cachedFaceImagePath: safePath
          })
          console.log('[diagnosis] cached face image:', safePath, 'base64 length:', String(fileRes.data || '').length)
          resolve(safePath)
        },
        fail: err => {
          console.warn('[diagnosis] cache face image read failed:', err)
          wx.setStorageSync('faceImagePath', safePath)
          this.setData({
            cachedFaceImagePath: safePath
          })
          resolve(safePath)
        }
      })
    })
    const persistentPath = this.buildPersistentImagePath(filePath)
    return new Promise(resolve => {
      fs.copyFile({
        srcPath: filePath,
        destPath: persistentPath,
        success: () => {
          saveFromPath(persistentPath).then(resolve)
        },
        fail: () => {
          saveFromPath(filePath).then(resolve)
        }
      })
    })
  },
  rmzxj(){
    wx.navigateTo({
      url: '/subpackagesC/cefuzhifengmian/cefuzhifengmian',
    })
  },
  // 检查实名状态
  checkRealName() {
    const realInfo = wx.getStorageSync('realInfo')
    if (!realInfo || !realInfo.realname || !realInfo.mobile) {
      this.setData({
        showRealNameModal: true,
        realName: realInfo && realInfo.realname || '',
        realPhone: realInfo && realInfo.mobile || '',
        privacyAgreed: !!(realInfo && (realInfo.realname || realInfo.mobile))
      })
    }
  },
  // 选择图片上传
  chooseImage() {
    if (this.data.isRestoringHistory) {
      wx.showToast({ title: '正在恢复记录，请稍候', icon: 'none' });
      return;
    }
    if (this.data.isAiTyping) {
      wx.showToast({
        title: '图片分析中，请稍候',
        icon: 'none'
      });
      return;
    }
    const that = this;
    wx.chooseImage({
      count: 1,
      sizeType: ['compressed'],
      sourceType: ['album', 'camera'],
      success: (res) => {
        const tempFilePath = res.tempFilePaths[0];
        if (!tempFilePath) {
          wx.showToast({ title: '没有获取到所选图片', icon: 'none' });
          return;
        }

        that.setData({
          imageUrl: tempFilePath,
          imageBase64: ''
        });
        // 上传只依赖选择器提供的临时文件；缓存单独运行，避免本地读写阻塞网络上传。
        that.sendImageMessage(tempFilePath);
        Promise.resolve().then(() => that.cacheSelectedFaceImage(tempFilePath)).catch(err => {
          console.warn('[diagnosis] cache selected image failed; upload continues:', err);
        });
      }
    });
  },

  // 发送图片消息
  sendImageMessage(filePath) {
    if (!filePath) {
      wx.showToast({
        title: '图片选择失败',
        icon: 'none'
      });
      return;
    }

    // 添加用户图片消息到列表
    this.addUserMessage('[图片]', 'image', this.data.imageUrl);

    // 显示AI加载状态
    this.showAiLoading();

    // 调用千问面部问题识别接口
    this.uploadAndAnalyzeImage(filePath);
  },

  async uploadAndAnalyzeImage(filePath) {
    const task = this.beginDiagnosisProgress();
    task.appendReport = true;
    try {
      this.setData({
        isAiTyping: true
      });
      const conversationId = await this.ensureOpenConversationForMessage()
      if (!this.isCurrentDiagnosisProgress(task)) return;
      task.conversationId = conversationId;
      if (!conversationId) {
        throw new Error('会话创建失败，请稍后重试')
      }
      // 图片必须先进入开放会话资源，再通过 messages 触发面诊，
      // 这样视觉识别结果和后续追问都会写入同一份历史记录。
      const response = await miniappOpenApi.analyzeConversationImage(
        conversationId,
        filePath,
        miniappOpenApi.DEFAULT_ANALYZE_MESSAGE,
        progress => {
          this.updateDiagnosisProgress(task, {
            stageLabel: progress.stage === 'compressing' ? '准备照片' : progress.stage === 'uploading' ? '上传照片' : '准备分析',
            stageMessage: progress.message
          });
          if (progress.resourceId && this.isCurrentDiagnosisProgress(task)) {
            task.resourceId = progress.resourceId;
            task.requestId = progress.clientMessageId;
            task.submitted = true;
            this.pollDiagnosisProgress(task);
          }
        }
      )
      if (!this.isCurrentDiagnosisProgress(task)) return;
      const normalized = normalizeMessageResponse(response, conversationId)
      if (!normalized.faceVisionAnalysis && response && response.faceConsultResult) {
        normalized.meta = Object.assign({}, normalized.meta, {
          faceConsultResult: response.faceConsultResult
        })
      }

      try {
        util.saveJsonCache('rawApiResponse', response)
      } catch (e) {
        console.warn('[diagnosis] persist rawApiResponse file cache failed:', e);
      }
      await this.completeDiagnosisProgress(normalized, true, task)
    } catch (err) {
      if (!this.isCurrentDiagnosisProgress(task)) return;
      if (this.resumeDiagnosisAfterDisconnect(task, err)) return;
      this.updateDiagnosisProgress(task, { failed: true, stageLabel: '本次分析未完成', stageMessage: err.message || '请稍后重试' });
      this.handleOpenAiFail('分析失败，请重试', err);
    } finally {
      if (this.isCurrentDiagnosisProgress(task) && !task.recovering && !task.finalizing) this.stopDiagnosisProgress();
    }
  },

  async ensureOpenConversationForMessage() {
    const conversationId = this.getOpenConversationId();
    if (conversationId) {
      return conversationId;
    }
    return this.createDiagnosisConversation();
  },

  saveOpenConversationId(conversationId) {
    this.setData({
      conversationId: conversationId || ''
    });

    if (conversationId) {
      miniappOpenApi.setStoredConversationId(conversationId, DIAGNOSIS_CONVERSATION_KEY);
      miniappOpenApi.setStoredConversationId(conversationId);
    } else {
      miniappOpenApi.clearStoredConversationId(DIAGNOSIS_CONVERSATION_KEY);
      miniappOpenApi.clearStoredConversationId();
    }
  },

  restoreDiagnosisHistoryTap() {
    return this.showDiagnosisHistoryPage(1)
  },

  async showDiagnosisHistoryPage(page) {
    if (this.data.isRestoringHistory || this.data.isAiTyping || this._listingHistory) return
    this._listingHistory = true
    wx.showLoading({ title: '读取历史...', mask: true })
    let result
    try {
      result = await miniappOpenApi.listConversations({ page, pageSize: 4 })
    } catch (err) {
      wx.hideLoading()
      this._listingHistory = false
      wx.showToast({ title: err.message || '读取历史失败', icon: 'none' })
      return
    }
    const items = Array.isArray(result && result.items) ? result.items : []
    if (!items.length) {
      wx.hideLoading()
      this._listingHistory = false
      wx.showToast({ title: '暂无历史记录', icon: 'none' })
      return
    }
    // 列表摘要由后端做轻量查询，旧数据或结果仅保存在详情消息时摘要可能为空。
    // 对没有摘要标记的会话补读详情，确保面诊记录不会被误标为“聊天”。
    const enrichedItems = await Promise.all(items.map(async item => {
      if (hasFaceDiagnosisPayload(item)) return item
      try {
        const snapshot = await miniappOpenApi.getConversation(item.conversationId, { timeout: 15000 })
        return Object.assign({}, item, {
          faceVisionAnalysis: getLatestHistoryResult(snapshot, 'faceVisionAnalyses'),
          faceConsultResult: getLatestHistoryResult(snapshot, 'faceConsultResults'),
          _historySnapshot: snapshot
        })
      } catch (err) {
        console.warn('[diagnosis] enrich history item failed:', item && item.conversationId, err)
        return item
      }
    }))
    wx.hideLoading()
    this._listingHistory = false
    const labels = enrichedItems.map(item => {
      const time = String(item.updatedAt || item.createdAt || '').replace('T', ' ').slice(0, 16)
      const kind = hasFaceDiagnosisPayload(item) ? '面诊' : '聊天'
      return `${kind} · ${String(item.title || '未命名会话').slice(0, 12)} ${time}`
    })
    const previousIndex = page > 1 ? labels.push('上一页') - 1 : -1
    const total = Number(result && result.pagination && result.pagination.total || 0)
    const nextIndex = total > page * 4 ? labels.push('下一页') - 1 : -1
    wx.showActionSheet({
      itemList: labels,
      success: res => {
        if (res.tapIndex === previousIndex) return this.showDiagnosisHistoryPage(page - 1)
        if (res.tapIndex === nextIndex) return this.showDiagnosisHistoryPage(page + 1)
        const item = enrichedItems[res.tapIndex]
        if (item) this.restoreDiagnosisHistory(item.conversationId, { manual: true })
      }
    })
  },

  async restoreDiagnosisHistory(conversationId, options) {
    const opts = options || {};
    const targetConversationId = conversationId || this.getOpenConversationId();
    if (!targetConversationId) {
      if (!opts.silent) {
        wx.showToast({
          title: '暂无历史记录',
          icon: 'none'
        });
      }
      return false;
    }
    if (this.data.isRestoringHistory) {
      return false;
    }

    this.setData({
      isRestoringHistory: true,
      historyStatusText: '正在恢复历史记录...',
      isAiTyping: false,
      showWelcome: false
    });

    try {
      const snapshot = await miniappOpenApi.getConversation(targetConversationId, {
        timeout: HISTORY_RESTORE_TIMEOUT_MS
      });
      const serverMessages = Array.isArray(snapshot && snapshot.messages)
        ? snapshot.messages.map(item => mergeHistoryDiagnosisMeta(item, snapshot))
        : [];
      if (!serverMessages.length) {
        this.setData({
          isRestoringHistory: false,
          historyStatusText: '',
          showWelcome: !(this.data.messageList && this.data.messageList.length)
        });
        if (!opts.silent) {
          wx.showToast({
            title: '暂无历史记录',
            icon: 'none'
          });
        }
        return false;
      }

      const nextConversationId = coalesce(snapshot && snapshot.conversationId, targetConversationId);
      const latestHistoryImage = findLatestRestoredImageValue(serverMessages);
      const restorableMessages = getRecentRestorableMessages(serverMessages);
      this.setData({
        historyStatusText: serverMessages.length > restorableMessages.length
          ? `正在整理最近${restorableMessages.length}条历史记录...`
          : '正在整理历史记录...'
      });
      const restored = await this.buildRestoredMessageList(restorableMessages, nextConversationId, latestHistoryImage, snapshot);
      const latestImage = restored.latestImage || this.data.cachedFaceImagePath || this.data.imageUrl || '';
      this.saveOpenConversationId(nextConversationId);
      if (latestImage) {
        wx.setStorageSync('faceImagePath', latestImage);
      }
      this.setData({
        messageList: restored.messageList,
        showWelcome: restored.messageList.length === 0,
        isRestoringHistory: false,
        historyStatusText: '',
        isAiTyping: false,
        isFirstImageUpload: !restored.hasImageHistory,
        cachedFaceImagePath: latestImage,
        imageUrl: latestImage || this.data.imageUrl
      });
      if (!opts.silent) {
        wx.showToast({
          title: '已恢复历史记录',
          icon: 'success'
        });
      }
      this.scrollToBottom();
      return true;
    } catch (err) {
      console.warn('[diagnosis] restore history failed:', err);
      if (isConversationMissingError(err)) {
        this.saveOpenConversationId('');
      }
      this.setData({
        isRestoringHistory: false,
        historyStatusText: '',
        isAiTyping: false,
        showWelcome: !(this.data.messageList && this.data.messageList.length)
      });
      if (!opts.silent) {
        wx.showToast({
          title: err && err.message ? err.message.slice(0, 18) : '历史记录恢复失败',
          icon: 'none'
        });
      }
      return false;
    }
  },

  async buildRestoredMessageList(serverMessages, conversationId, historyImage, historySnapshot) {
    const messageList = [];
    let latestImage = historyImage || this.data.cachedFaceImagePath || this.data.imageUrl || wx.getStorageSync('faceImagePath') || '';
    latestImage = await resolveBase64Image(latestImage);
    let hasImageHistory = false;
    const mergedServerMessages = serverMessages.map(item => mergeHistoryDiagnosisMeta(item || {}, historySnapshot));
    const latestReportIndex = findLatestReportMessageIndex(mergedServerMessages);
    let latestDiagnosisReport = null;

    for (let index = 0; index < serverMessages.length; index += 1) {
      const item = mergedServerMessages[index];
      const role = item.role === 'assistant' ? 'assistant' : 'user';
      const rawText = role === 'assistant' ? formatAssistantText(getServerMessageText(item)) : getServerMessageText(item);
      const baseTime = getRestoredMessageTime(item, index);

      if (role === 'user') {
        const images = buildRestoredUserImages(item, rawText);
        const firstImage = images.find(image => image && image.src);
        const displayText = stripUploadedImageBlock(rawText);
        const isDefaultAnalyzeText = normalizeText(displayText) === normalizeText(miniappOpenApi.DEFAULT_ANALYZE_MESSAGE);

        if (firstImage) {
          latestDiagnosisReport = null;
          latestImage = await resolveBase64Image(firstImage.src);
          hasImageHistory = true;
          messageList.push({
            type: 'user',
            msgType: 'image',
            content: '[图片]',
            imageUrl: latestImage,
            time: baseTime + messageList.length
          });
          if (displayText && !isDefaultAnalyzeText) {
            messageList.push({
              type: 'user',
              msgType: 'text',
              content: displayText,
              imageUrl: '',
              time: baseTime + messageList.length
            });
          }
        } else if (displayText) {
          messageList.push({
            type: 'user',
            msgType: 'text',
            content: displayText,
            imageUrl: '',
            time: baseTime + messageList.length
          });
        } else if (images.length) {
          messageList.push({
            type: 'user',
            msgType: 'text',
            content: images.map(image => image.note || image.title).filter(Boolean).join('\n') || '[历史图片]',
            imageUrl: '',
            time: baseTime + messageList.length
          });
        }
        continue;
      }

      const meta = item.meta && typeof item.meta === 'object' ? item.meta : {};
      // 接口调整：faceVisionAnalysis 可能在顶层或 meta 中
      const faceVisionAnalysis = (item && item.faceVisionAnalysis) ||
        (meta && meta.faceVisionAnalysis) ||
        null;
      const nextMeta = faceVisionAnalysis && !meta.faceVisionAnalysis
        ? Object.assign({}, meta, { faceVisionAnalysis })
        : meta;
      const normalized = {
        conversationId,
        reply: rawText,
        message: rawText,
        meta: nextMeta,
        faceVisionAnalysis,
        raw: item,
        followups: Array.isArray(item.followupQuestions)
          ? item.followupQuestions
          : Array.isArray(nextMeta.followupQuestions)
            ? nextMeta.followupQuestions
            : []
      };
      const content = rawText || buildReplyText(normalized);
      if (shouldBuildRestoredReport(nextMeta)) {
        latestDiagnosisReport = buildDiagnosisReport(normalized, latestImage);
      }
      let report = index === latestReportIndex && shouldBuildRestoredReport(nextMeta)
        ? latestDiagnosisReport : null;
      let analysisAttachment = !nextMeta.followupMode && !shouldBuildRestoredReport(nextMeta) && latestDiagnosisReport
        ? selectFollowupVisual(latestDiagnosisReport, messageList.length ? messageList[messageList.length - 1].content : '')
        : null;

      if (report) {
        report = await hydrateBase64Images(report);
        hasImageHistory = true;
      }
      if (analysisAttachment) analysisAttachment = await hydrateBase64Images(analysisAttachment);

      messageList.push({
        type: 'ai',
        content,
        replyHtml: this.formatMessageContent(content),
        detailReplyLines: this.splitDetailedReplyLines(content),
        hasGiftLink: false,
        qwenThinking: formatThinkingForDisplay(nextMeta.qwenThinking) || null,
        qwenThinkingHtml: this.formatMessageContent(nextMeta.qwenThinking && nextMeta.qwenThinking.content || ''),
        thinkingExpanded: false,
        messageParts: [{
          type: 'text',
          content: this.formatMessageContent(content)
        }],
        report,
        analysisAttachment,
        time: baseTime + messageList.length
      });
    }

    return {
      messageList,
      latestImage,
      hasImageHistory
    };
  },

  startNewDiagnosisConversation() {
    if (this.data.isRestoringHistory || this.data.isAiTyping) {
      return;
    }

    wx.showModal({
      title: '开启新对话',
      content: '将开始新的对话，已有聊天和面诊结果仍可在历史记录中查看。',
      confirmText: '新对话',
      cancelText: '取消',
      success: res => {
        if (res.confirm) {
          this.resetOpenDiagnosisConversation();
        }
      }
    });
  },

  async resetOpenDiagnosisConversation() {
    this.stopDiagnosisProgress();
    // 开启新会话只切换本地会话，不能调用 context/clear 删除旧历史。
    this._conversationGeneration = (this._conversationGeneration || 0) + 1
    this._creatingConversation = null
    this.saveOpenConversationId('');
    miniappOpenApi.clearStoredConversationId();
    wx.removeStorageSync('faceImagePath');
    wx.removeStorageSync('faceBase64');
    wx.removeStorageSync('miniappAnalyzeResponse');
    try {
      util.clearJsonCache('rawApiResponse');
    } catch (e) {}
    this.setData({
      imageUrl: '',
      imageBase64: '',
      message: '',
      messageList: [],
      showWelcome: true,
      isAiTyping: false,
      isFirstImageUpload: true,
      isRestoringHistory: false,
      historyStatusText: '',
      cachedFaceImagePath: '',
      showDetailModal: false,
      currentDetail: null,
      showFocusPreview: false,
      focusPreviewCard: null
    });
    wx.showToast({
      title: '已开启新对话',
      icon: 'success'
    });
  },


  async finishOpenAiReply(normalized, appendGift, progressTask, pendingEnrichment) {
    let reply = buildReplyText(normalized);
    const reportImage = this.data.cachedFaceImagePath || this.data.imageUrl;
    let diagnosis = normalized;
    if (appendGift && !shouldBuildRestoredReport(diagnosis && diagnosis.meta)) {
      diagnosis = await this.restoreDiagnosisResponseMeta(diagnosis);
    }
    if (progressTask && !this.isCurrentDiagnosisProgress(progressTask)) return;
    let report = appendGift ? buildDiagnosisReport(diagnosis, reportImage) : null;
    if (normalized && normalized.conversationId) {
      this.saveOpenConversationId(normalized.conversationId);
    }
    if (report) {
      report = await hydrateBase64Images(report);
      if (pendingEnrichment) report.quickQuestions = (diagnosis.meta.followupQuestions || []).map(formatAssistantText);
    }
    if (progressTask) {
      if (!this.isCurrentDiagnosisProgress(progressTask)) return;
      if (pendingEnrichment && progressTask.finalizing) return;
      const previous = this.data.messageList[progressTask.index] || {};
      progressTask.reportReady = true;
      clearInterval(progressTask.clock);
      this.setData({
        [`messageList[${progressTask.index}]`]: {
          type: 'ai', content: reply, report, time: previous.time || Date.now(),
          replyHtml: this.formatMessageContent(reply),
          detailReplyLines: this.splitDetailedReplyLines(reply),
          messageParts: [{ type: 'text', content: this.formatMessageContent(reply) }],
          qwenThinking: formatThinkingForDisplay(diagnosis.meta && diagnosis.meta.qwenThinking || previous.qwenThinking),
          qwenThinkingHtml: this.formatMessageContent((diagnosis.meta && diagnosis.meta.qwenThinking || previous.qwenThinking || {}).content || ''),
          thinkingScrollTop: previous.thinkingScrollTop || 0,
          thinkingExpanded: progressTask.thinkingTouched ? Boolean(previous.thinkingExpanded) : false,
          reportPending: Boolean(pendingEnrichment)
        },
        isAiTyping: Boolean(pendingEnrichment)
      });
    } else {
      this.addAiMessage(reply, report);
    }
    if (appendGift) {
      this.setData({
        isFirstImageUpload: false
      });
    }
  },

  async restoreDiagnosisResponseMeta(normalized) {
    const conversationId = normalized && normalized.conversationId;
    if (!conversationId || !miniappOpenApi.getConversation) return normalized;
    try {
      const snapshot = await miniappOpenApi.getConversation(conversationId, { timeout: 15000 });
      const messages = Array.isArray(snapshot && snapshot.messages) ? snapshot.messages : [];
      const responseId = String(normalized.raw && normalized.raw.messageId || '');
      let message = responseId ? messages.find(item => String(item.id || item.messageId || '') === responseId) : null;
      if (!message) {
        const index = findLatestReportMessageIndex(messages.map(item => mergeHistoryDiagnosisMeta(item, snapshot)));
        if (index >= 0) message = messages[index];
      }
      if (!message) return normalized;
      const enriched = mergeHistoryDiagnosisMeta(message, snapshot);
      if (!shouldBuildRestoredReport(enriched.meta)) return normalized;
      return Object.assign({}, normalized, {
        meta: enriched.meta,
        faceVisionAnalysis: enriched.faceVisionAnalysis || enriched.meta.faceVisionAnalysis,
        raw: Object.assign({}, normalized.raw, enriched)
      });
    } catch (error) {
      console.warn('[diagnosis] restore live analysis report failed:', error);
      return normalized;
    }
  },

  handleOpenAiFail(title, err) {
    console.error(title, err);
    this.setData({
      isAiTyping: false
    });
    wx.showToast({
      title: err && err.message ? formatAssistantText(err.message).slice(0, 18) : formatAssistantText(title),
      icon: 'none'
    });
  },

  // 按钮1 - 关于小慧
  handleButton1() {
    const userMsg = '关于小慧|你的AI变美搭子';
    const aiReply = '嗨！我是你的AI变美搭子小慧。我的使命，就是做你一面"科学的镜子"，帮你更温柔、客观地看清自己独特的美~\n我们可以先随便聊聊你的小困扰，或者马上进行一个AI面诊，生成一份专属于你的初阶美学评估报告。\n这份报告会像一位懂你的朋友，帮你分析：\n△ 轮廓线条是否流畅和谐？\n△ 五官（眼、鼻…）有哪些亮点和可以更精致的地方？\n△ 基于你的特点，有哪些清晰的优化思路？\n\n想试试吗？你只需要发我一张清晰的正面素颜照，我就能为你生成这份专属报告。这会是帮你理清思路、与专家高效沟通的绝佳起点哦~\n#变美的事，找小慧就对了';
    this.quickSendMessage(userMsg, aiReply);
  },

  // 按钮2 - 点亮「心灵之窗」
  handleButton2() {
    const userMsg = '点亮「心灵之窗」';
    const aiReply = '都说眼睛是心灵的窗户。如果觉得眼睛不够有神、显疲态，可能是双眼皮形态、眼皮松弛或者内眼角的一点影响。发我一张你的眼部正面照片吧，我可以先帮你看看可能的原因，然后我们聊聊双眼皮、开眼角等不同方式能带来怎样的改变。\n#变美的事，找小慧就对了';
    this.quickSendMessage(userMsg, aiReply);
  },

  // 按钮3 - 重塑「面中之王」
  handleButton3() {
    const userMsg = '重塑「面中之王」';
    const aiReply = '鼻子是面部的核心，调整的关键是让它和你的整体脸型搭配和谐，而不是单纯变高。你更喜欢自然直鼻还是微翘水滴鼻的风格？发我一张你的正面和侧面脸部照片，我可以帮你分析鼻梁高度、鼻尖形状等，然后聊聊注射、假体或复合隆鼻这些选择分别适合什么情况。\n#变美的事，找小慧就对了';
    this.quickSendMessage(userMsg, aiReply);
  },

  // 按钮4 - 雕琢「身体曲线」
  handleButton4() {
    const userMsg = '雕琢「身体曲线」';
    const aiReply = '胸部之美，在于形态、大小和身体曲线的和谐。无论是想改善大小、形态，还是应对产后变化，我们都可以先聊聊。你更追求饱满挺拔的曲线，还是自然圆润的感觉？发我一张你的上半身照片（穿紧身衣即可），我可以先帮你做个初步的体型与比例分析，然后我们再一起了解假体、自体脂肪等不同方式的区别。\n#变美的事，找小慧就对了';
    this.quickSendMessage(userMsg, aiReply);
  },

  // 按钮5 - 打造「上镜轮廓」
  handleButton5() {
    const userMsg = '打造「上镜轮廓」';
    const aiReply = '流畅的脸部线条会让整体感觉更上镜。这通常和下颌线、颧骨的线条以及面部软组织的比例有关。你更希望让轮廓更柔和、更紧致，还是增加饱满度？发我一张你的正面脸部照片，我可以帮你标记关键位置，然后我们聊聊瘦脸针、吸脂或填充等不同的改善思路。\n#变美的事，找小慧就对了';
    this.quickSendMessage(userMsg, aiReply);
  },

  // 快速发送消息（固定回复，不请求接口）
  quickSendMessage(userMsg, aiReply) {
    // 添加用户消息
    this.addUserMessage(userMsg);

    // 显示AI加载状态
    this.showAiLoading();

    // 延迟显示AI回复（模拟思考时间）
    setTimeout(() => {
      this.addAiMessage(aiReply);
    }, 1000);
  },

  // 输入消息
  handleMessageInput(e) {
    this.setData({
      message: e.detail.value
    });
  },

  previewReportImage(e) {
    const url = e.currentTarget.dataset.url || '';
    if (!url) {
      return;
    }
    wx.previewImage({
      current: url,
      urls: [url]
    });
  },

  previewMobileAnalysis(e) {
    const index = Number(e.currentTarget.dataset.msgIndex || 0);
    const message = (this.data.messageList || [])[index] || {};
    const visual = e.currentTarget.dataset.attachment
      ? message.analysisAttachment : message.report &&
        (e.currentTarget.dataset.visualKind === 'mole' ? message.report.moleVisual : message.report.mobileVisual);
    if (!visual || !visual.previewCard) return;
    // 用页面内预览保留清晰的原生序号，避免把长问题名称挤在图像上。
    this.openFocusPreview(Object.assign({}, visual.previewCard, {
        title: visual.title,
        issueLegend: visual.issues || [],
        summary: ''
      }));
  },

  getReportImageEchoScrollLeft(index) {
    const sys = wx.getSystemInfoSync ? wx.getSystemInfoSync() : {
      windowWidth: 375
    };
    const rpxToPx = Number(sys.windowWidth || 375) / 750;
    const cardWidth = 430 * rpxToPx;
    const gap = 18 * rpxToPx;
    const sideInset = 2 * rpxToPx;
    return Math.max(0, Math.round(index * (cardWidth + gap) - sideInset));
  },

  scrollToDiagnosisImageEchoCard(msgIndex, imageIndex) {
    wx.nextTick(() => {
      wx.pageScrollTo({
        selector: `#msg-${msgIndex}-image-echo-card-${imageIndex}`,
        duration: 120
      });
    });
  },

  handleImageEchoTap(e) {
    const msgIndex = Number(e.currentTarget.dataset.msgIndex || 0);
    const imageIndex = Number(e.currentTarget.dataset.index || 0);
    const messages = this.data.messageList || [];
    const message = messages[msgIndex] || {};
    const report = message.report || {};
    const imageEchoList = Array.isArray(report.imageEchoList) ? report.imageEchoList : [];
    const item = imageEchoList[imageIndex];

    if (!item || !item.image) {
      return;
    }

    if (item.action === 'toggle-drilldown') {
      const nextShow = !report.showVisualDrilldown;
      const nextActiveIndex = nextShow ? imageIndex : 0;
      const nextActiveEchoCardIndex = nextShow ? imageIndex : -1;
      const patch = {};
      patch[`messageList[${msgIndex}].report.showVisualDrilldown`] = nextShow;
      patch[`messageList[${msgIndex}].report.activeEchoCardIndex`] = nextActiveEchoCardIndex;
      patch[`messageList[${msgIndex}].report.activeDetailImageIndex`] = nextShow ? 1 : 0;
      patch[`messageList[${msgIndex}].report.imageEchoScrollLeft`] = this.getReportImageEchoScrollLeft(nextActiveIndex);
      this.setData(patch, () => {
        this.scrollToDiagnosisImageEchoCard(msgIndex, nextActiveIndex);
        if (nextShow) {
          setTimeout(() => {
            this.scrollToDiagnosisImageEchoCard(msgIndex, imageIndex);
          }, 120);
        }
      });
      return;
    }

    const patch = {};
    patch[`messageList[${msgIndex}].report.activeEchoCardIndex`] = imageIndex;
    patch[`messageList[${msgIndex}].report.imageEchoScrollLeft`] = this.getReportImageEchoScrollLeft(imageIndex);
    this.setData(patch, () => {
      this.scrollToDiagnosisImageEchoCard(msgIndex, imageIndex);
    });
    this.previewReportImage(e);
  },

  openReportDetail(e) {
    const msgIndex = Number(e.currentTarget.dataset.msgIndex || 0);
    const sectionIndex = Number(e.currentTarget.dataset.sectionIndex || 0);
    const message = (this.data.messageList || [])[msgIndex] || {};
    const sections = message.report && Array.isArray(message.report.visualDetailSections)
      ? message.report.visualDetailSections
      : [];
    const section = sections[sectionIndex];

    if (!section) {
      return;
    }

    this.showReportDetail(section);
  },

  openReportDetailByKey(e) {
    const msgIndex = Number(e.currentTarget.dataset.msgIndex || 0);
    const sectionKey = e.currentTarget.dataset.sectionKey || '';
    const message = (this.data.messageList || [])[msgIndex] || {};
    const sections = message.report && Array.isArray(message.report.visualDetailSections)
      ? message.report.visualDetailSections
      : [];
    const section = sections.find(item => item && item.key === sectionKey);

    if (!section) {
      this.previewReportImage(e);
      return;
    }

    this.showReportDetail(section);
  },

  showReportDetail(section) {
    const rawDetail = createDetailFromSection(section);
    prepareDetailModalData(rawDetail).then(detail => {
      this.setData({
        currentDetail: detail,
        showDetailModal: true,
        showFocusPreview: false,
        focusPreviewCard: null
      });
    }).catch(err => {
      console.warn('[diagnosis] prepare detail modal failed:', err);
      this.setData({
        currentDetail: normalizeDetailShape(rawDetail),
        showDetailModal: true,
        showFocusPreview: false,
        focusPreviewCard: null
      });
    });
  },

  handleDetailPreviewImageError() {
    const detail = this.data.currentDetail || {};
    if (!detail.previewCard || !detail.image) {
      return;
    }
    this.setData({
      currentDetail: Object.assign({}, detail, {
        previewCard: null
      })
    });
  },

  closeDetailModal() {
    this.setData({
      showDetailModal: false,
      showFocusPreview: false,
      focusPreviewCard: null
    });
  },

  previewModalImage(e) {
    const url = e.currentTarget.dataset.url || '';
    if (!url) {
      return;
    }
    wx.previewImage({
      current: url,
      urls: [url]
    });
  },

  previewDetailPreviewCard() {
    const detail = this.data.currentDetail || {};
    const card = detail.previewCard;
    if (!card || !card.source) {
      return;
    }
    this.openFocusPreview(Object.assign({}, card, {
        title: card.title || detail.modalTitle || detail.title || '',
        summary: card.summary || detail.note || detail.modalIntro || ''
      }));
  },

  previewDetailFocusCard(e) {
    const detail = this.data.currentDetail || {};
    const index = Number(e.currentTarget.dataset.focusIndex || 0);
    const card = Array.isArray(detail.focusCards) ? detail.focusCards[index] : null;
    if (!card) {
      return;
    }
    this.openFocusPreview(card);
  },

  previewDetailBlockFocusCard(e) {
    const detail = this.data.currentDetail || {};
    const blockIndex = Number(e.currentTarget.dataset.blockIndex || 0);
    const focusIndex = Number(e.currentTarget.dataset.focusIndex || 0);
    const blocks = Array.isArray(detail.blocks) ? detail.blocks : [];
    const block = blocks[blockIndex] || {};
    const card = Array.isArray(block.focusCards) ? block.focusCards[focusIndex] : null;
    if (!card) {
      return;
    }
    this.openFocusPreview(card);
  },

  openFocusPreview(card) {
    const sys = wx.getSystemInfoSync ? wx.getSystemInfoSync() : {};
    const viewportWidth = Number(sys.windowWidth || 375) * 594 / 750;
    // Crop cards can have a different aspect ratio from the original image.
    const ratioMatch = /padding-top:([\d.]+)%/.exec(card.frameStyle || '');
    const ratio = ratioMatch ? Number(ratioMatch[1]) / 100
      : Number(card.height || 1) / Number(card.width || 1);
    const height = Math.min(viewportWidth * ratio, Number(sys.windowHeight || 667) * 0.48);
    const width = height / ratio;
    clearTimeout(this._focusPreviewSyncTimer);
    this._focusPreviewTouchActive = false;
    this._focusPreviewTransform = { scale: 1, x: (viewportWidth - width) / 2, y: 0 };
    this.setData({
      showFocusPreview: true,
      focusPreviewCard: card,
      focusPreviewViewportStyle: `width:${viewportWidth}px;height:${height}px;`,
      focusPreviewImageStyle: `width:${width}px;height:${height}px;`,
      focusPreviewBaseX: (viewportWidth - width) / 2,
      focusPreviewX: (viewportWidth - width) / 2,
      focusPreviewY: 0,
      focusPreviewScale: 1,
      focusPreviewZoomPercent: 100
    });
  },

  handleFocusPreviewScale(e) {
    const scale = Number(e.detail.scale);
    if (!this.data.showFocusPreview || !Number.isFinite(scale)) return;
    this._focusPreviewTransform = Object.assign({}, this._focusPreviewTransform, { scale });
    this.rememberFocusPreviewPosition(e.detail);
    const percent = Math.round(scale * 100);
    if (percent !== this.data.focusPreviewZoomPercent) this.setData({ focusPreviewZoomPercent: percent });
    this.scheduleFocusPreviewSync();
  },

  handleFocusPreviewMove(e) {
    if (!this.data.showFocusPreview) return;
    this.rememberFocusPreviewPosition(e.detail);
    this.scheduleFocusPreviewSync();
  },

  rememberFocusPreviewPosition(detail) {
    const { x, y } = detail;
    if (Number.isFinite(x) && Number.isFinite(y)) {
      this._focusPreviewTransform = Object.assign({}, this._focusPreviewTransform, { x, y });
    }
  },

  startFocusPreviewGesture() {
    this._focusPreviewTouchActive = true;
    clearTimeout(this._focusPreviewSyncTimer);
  },

  endFocusPreviewGesture(e) {
    this._focusPreviewTouchActive = Boolean(e.touches && e.touches.length);
    this.scheduleFocusPreviewSync();
  },

  scheduleFocusPreviewSync() {
    clearTimeout(this._focusPreviewSyncTimer);
    if (this._focusPreviewTouchActive || !this.data.showFocusPreview) return;
    const transform = this._focusPreviewTransform;
    if (!transform || (transform.scale === this.data.focusPreviewScale &&
        transform.x === this.data.focusPreviewX && transform.y === this.data.focusPreviewY)) return;
    // Never feed native scale/move events straight back into the active gesture.
    // Wait for touch end and any final boundary adjustment to settle first.
    this._focusPreviewSyncTimer = setTimeout(() => {
      if (this._focusPreviewTouchActive || !this.data.showFocusPreview || this._diagnosisDisposed ||
          this._focusPreviewTransform !== transform) return;
      this.setData({ focusPreviewScale: transform.scale, focusPreviewX: transform.x, focusPreviewY: transform.y });
    }, 100);
  },

  changeFocusPreviewZoom(e) {
    clearTimeout(this._focusPreviewSyncTimer);
    const step = Number(e.currentTarget.dataset.step || 0);
    const current = this._focusPreviewTransform || {};
    const scale = Math.max(1, Math.min(4, Number(current.scale || this.data.focusPreviewScale || 1) + step));
    this._focusPreviewTransform = Object.assign({}, current, { scale });
    this.setData({ focusPreviewScale: scale, focusPreviewZoomPercent: Math.round(scale * 100) });
  },

  resetFocusPreviewZoom() {
    clearTimeout(this._focusPreviewSyncTimer);
    this._focusPreviewTransform = { scale: 1, x: this.data.focusPreviewBaseX || 0, y: 0 };
    this.setData({
      focusPreviewScale: 1, focusPreviewZoomPercent: 100,
      focusPreviewX: this.data.focusPreviewBaseX || 0, focusPreviewY: 0
    });
  },

  closeFocusPreview() {
    clearTimeout(this._focusPreviewSyncTimer);
    this._focusPreviewTouchActive = false;
    this._focusPreviewTransform = null;
    this.setData({
      showFocusPreview: false,
      focusPreviewCard: null
    });
  },

  preventBubble() {},

  askReportQuestion(e) {
    const text = e.currentTarget.dataset.text || '';
    if (!text || this.data.isAiTyping) {
      return;
    }
    this.sendTextMessage(text);
  },

  // 发送消息
  sendMessage() {
    if (this.data.isAiTyping) {
      wx.showToast({
        title: '图片分析中，请稍候',
        icon: 'none'
      });
      return;
    }
    if (!this.data.message.trim()) {
      wx.showToast({
        title: '请输入消息',
        icon: 'none'
      });
      return;
    }

    const msg = this.data.message;

    // 清空输入框
    this.setData({
      message: ''
    });

    // 发送文本消息
    this.sendTextMessage(msg);
  },

  // 发送文本消息
  sendTextMessage(text) {
    // 添加用户消息到列表
    this.addUserMessage(text);

    // 显示AI加载状态
    this.showAiLoading();

    this.sendOpenTextMessage(text);
  },

  async sendOpenTextMessage(text) {
    const task = this.beginDiagnosisProgress();
    task.clientMessageId = `miniapp_followup_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    this.updateDiagnosisProgress(task, { stageLabel: '准备追问', stageMessage: '正在读取当前照片分析和对话上下文。' });
    try {
      let conversationId = await this.ensureOpenConversationForMessage();
      if (!this.isCurrentDiagnosisProgress(task)) return;
      const send = () => {
        task.conversationId = conversationId;
        task.submitted = true;
        this.pollDiagnosisProgress(task);
        return this.postOpenTextMessage(conversationId, text, task.clientMessageId);
      };
      let response;
      try {
        response = await send();
      } catch (err) {
        if (!isConversationMissingError(err) || !this.isCurrentDiagnosisProgress(task)) throw err;
        this.saveOpenConversationId('');
        conversationId = await this.ensureOpenConversationForMessage();
        if (!this.isCurrentDiagnosisProgress(task)) return;
        response = await send();
      }
      if (!this.isCurrentDiagnosisProgress(task)) return;
      await this.completeDiagnosisProgress(normalizeMessageResponse(response, conversationId), false, task);
      this.scrollToBottom();
    } catch (err) {
      if (!this.isCurrentDiagnosisProgress(task)) return;
      if (this.resumeDiagnosisAfterDisconnect(task, err)) return;
      const current = this.data.messageList[task.index];
      const thinking = current && current.qwenThinking;
      await this.finishOpenAiReply({ reply: '本轮回复未完整返回，请重试这个问题。', meta: {
        qwenThinking: thinking ? Object.assign({}, thinking, { status: 'failed' }) : null
      } }, false, task);
      this.handleOpenAiFail('发送失败，请重试', err);
    } finally {
      if (this.isCurrentDiagnosisProgress(task) && !task.recovering && !task.finalizing) this.stopDiagnosisProgress();
    }
  },

  async resolveFollowupVisual(conversationId, text) {
    // 会话切换、新上传图片后都不能拿上一次会话的图来回答。
    const messages = this.data.messageList || [];
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const item = messages[i];
      if (item.report) return selectFollowupAttachment(item.report, text);
      if (item.type === 'user' && item.msgType === 'image') return null;
    }
    try {
      const snapshot = await miniappOpenApi.getConversation(conversationId, { timeout: 15000 });
      const serverMessages = (Array.isArray(snapshot.messages) ? snapshot.messages : [])
        .map(item => mergeHistoryDiagnosisMeta(item, snapshot));
      const index = findLatestReportMessageIndex(serverMessages);
      if (index < 0) return null;
      if (serverMessages.slice(index + 1).some(item => item.role === 'user' &&
        buildRestoredUserImages(item, getServerMessageText(item)).some(image => image && image.src))) return null;
      // 本地缺少报告时从当前会话恢复已有结果，不重新发起图片识别。
      const diagnosis = normalizeMessageResponse(serverMessages[index], conversationId);
      diagnosis.meta = serverMessages[index].meta || {};
      return selectFollowupAttachment(buildDiagnosisReport(diagnosis,
        findLatestRestoredImageValue(serverMessages) || this.data.cachedFaceImagePath || this.data.imageUrl), text);
    } catch (error) {
      console.warn('[diagnosis] restore followup image failed:', error);
      wx.showToast({ title: '回复已收到，分析图读取失败，请从历史记录重试', icon: 'none' });
      return null;
    }
  },

  postOpenTextMessage(conversationId, text, clientMessageId) {
    return miniappOpenApi.sendMessage(conversationId, {
      message: text,
      clientMessageId: clientMessageId || `miniapp_${Date.now()}`
    });
  },

  // 添加用户消息
  addUserMessage(content, msgType = 'text', imageUrl = '') {
    const newMessage = {
      type: 'user',
      msgType: msgType,
      content: content,
      imageUrl: imageUrl,
      time: new Date().getTime()
    };
    this.setData({
      messageList: [...this.data.messageList, newMessage],
      showWelcome: false
    });

    // 滚动到底部
    this.scrollToBottom();
  },

  // 添加AI消息
  addAiMessage(content, report = null, analysisAttachment = null) {
    content = formatAssistantText(content);
    // 检查是否包含"点击领取"
    const hasGiftLink = /#点击领取/.test(content);

    // 如果包含见面礼链接，拆分消息
    let messageParts = [];
    if (hasGiftLink) {
      // 查找见面礼文字
      const giftRegex = /(#点击领取[^\n#]*)/;
      const match = content.match(giftRegex);

      if (match) {
        const giftText = match[1];
        const parts = content.split(giftText);

        // 前半部分
        if (parts[0]) {
          messageParts.push({
            type: 'text',
            content: this.formatMessageContent(parts[0])
          });
        }

        // 见面礼链接部分
        messageParts.push({
          type: 'gift-link',
          content: giftText
        });

        // 后半部分
        if (parts[1]) {
          messageParts.push({
            type: 'text',
            content: this.formatMessageContent(parts[1])
          });
        }
      }
    } else {
      // 没有见面礼链接，正常格式化
      messageParts.push({
        type: 'text',
        content: this.formatMessageContent(content)
      });
    }

    const newMessage = {
      type: 'ai',
      content: content,
      replyHtml: this.formatMessageContent(content),
      detailReplyLines: this.splitDetailedReplyLines(content),
      hasGiftLink: hasGiftLink,
      messageParts: messageParts,
      report,
      analysisAttachment,
      time: new Date().getTime()
    };

    const nextIndex = this.data.messageList.length;

    this.setData({
      messageList: [...this.data.messageList, newMessage],
      isAiTyping: false
    });

    // 滚动到底部
    this.scrollToBottom();
    if (report) {
      this.scrollToMessage(nextIndex);
    }
  },

  // 格式化消息内容（处理#标签和换行）
  formatMessageContent(text) {
    const source = stripFaceLandmarkReferences(text).replace(
      /(\S)[\t ]+(?=\d{1,2}[.、](?:识别判断|治疗方案|生活建议|预测建议))/g, '$1\n'
    );
    return renderModelMarkdown(source);
  },

  // 面诊详细回复通常由模型连续返回“1. … 2. …”文本；拆成独立行，避免在手机上连成一段。
  splitDetailedReplyLines(text) {
    const source = stripFaceLandmarkReferences(text).replace(/\r\n/g, '\n').trim();
    if (!source) return [];
    const lines = [];
    source.split(/\n+/).forEach(line => {
      const parts = line.split(/\s+(?=\d{1,2}[.、]\s*)/g)
        .map(item => item.trim())
        .filter(Boolean);
      lines.push(...parts);
    });
    return lines;
  },

  // 显示AI加载状态
  showAiLoading() {
    this.setData({
      isAiTyping: true
    });

    // 滚动到底部
    this.scrollToBottom();
  },

  // 滚动到底部
  scrollToBottom() {
    // 使用 nextTick 确保数据渲染完成后再滚动
    wx.nextTick(() => {
      // 直接滚动到一个足够大的值，确保到达底部
      wx.pageScrollTo({
        scrollTop: 999999,
        duration: 100 // 缩短动画时间，使滚动更快速流畅
      });
    });
  },

  // 显示见面礼弹窗
  scrollToMessage(index) {
    wx.nextTick(() => {
      wx.pageScrollTo({
        selector: `#msg-${index}`,
        duration: 120
      });
    });
  },

  // 测试版不提供活动领取。
  handleGiftLinkTap() {
    wx.showToast({
      title: '测试版未开放活动领取',
      icon: 'none'
    });
  },

  handleNameInput(e) {
    this.setData({ realName: e.detail.value });
  },

  handlePhoneInput(e) {
    this.setData({ realPhone: e.detail.value });
  },

  getRealPhoneNumber(e) {
    if (!e.detail || !e.detail.iv || !e.detail.encryptedData) return;
    wx.showLoading({ title: '获取中...', mask: true });
    req({
      url: util.baseUrl + '/newapi/api/WechatUser/getwxmobile',
      method: 'POST',
      data: {
        openid: wx.getStorageSync('openid'),
        encryptedData: e.detail.encryptedData,
        iv: e.detail.iv,
        session_key: wx.getStorageSync('sessionKey')
      },
      success: res => {
        wx.hideLoading();
        const phone = res && res.data && res.data.data !== undefined ? res.data.data : res && res.data;
        if (phone) this.setData({ realPhone: phone });
      },
      fail: err => {
        wx.hideLoading();
        console.error('获取手机号失败', err);
        wx.showToast({ title: '获取失败，请重试', icon: 'none' });
      }
    });
  },

  handleRealNameRequestComplete(res) {
    const code = res && res.data && res.data.code;
    if (String(code) === '14007') {
      this._realNameSubmitWaitingLogin = true;
      wx.hideLoading();
    }
  },

  submitRealName() {
    const { realName, realPhone } = this.data;
    if (!realName) {
      wx.showToast({ title: '请输入姓名', icon: 'none' });
      return;
    }
    if (!realPhone) {
      wx.showToast({ title: '请输入手机号', icon: 'none' });
      return;
    }
    if (!/^1[3-9]\d{9}$/.test(realPhone)) {
      wx.showToast({ title: '请输入正确的手机号', icon: 'none' });
      return;
    }

    const openid = wx.getStorageSync('openid');
    wx.showLoading({ title: '提交中...', mask: true });
    req({
      url: util.baseUrl + '/newapi/api/WechatUser/setmobile',
      method: 'POST',
      data: { openid, mobile: realPhone },
      complete: res => this.handleRealNameRequestComplete(res),
      success: () => {
        req({
          url: util.baseUrl + '/newapi/api/WechatUser/setrealnamecard',
          method: 'POST',
          data: { openid, realname: realName, cardno: '' },
          complete: res => this.handleRealNameRequestComplete(res),
          success: () => {
            req({
              url: util.baseUrl + '/newapi/api/WechatUser/getuserinfo',
              data: { openid },
              complete: res => this.handleRealNameRequestComplete(res),
              success: res => {
                wx.hideLoading();
                if (res && res.data && res.data.data) {
                  wx.setStorageSync('realInfo', Object.assign({}, wx.getStorageSync('realInfo'), res.data.data));
                } else {
                  wx.setStorageSync('realInfo', Object.assign({}, wx.getStorageSync('realInfo'), {
                    realname: realName,
                    mobile: realPhone
                  }));
                }
                this.setData({ showRealNameModal: false });
                wx.showToast({ title: '实名成功', icon: 'success' });
              },
              fail: err => {
                wx.hideLoading();
                console.error('获取用户信息失败', err);
                wx.showToast({ title: '实名失败，请重试', icon: 'none' });
              }
            });
          },
          fail: err => {
            wx.hideLoading();
            console.error('设置实名信息失败', err);
            wx.showToast({ title: '实名失败，请重试', icon: 'none' });
          }
        });
      },
      fail: err => {
        wx.hideLoading();
        console.error('设置手机号失败', err);
        wx.showToast({ title: '实名失败，请重试', icon: 'none' });
      }
    });
  },

  // 复制消息内容
  copyMessage(e) {
    const content = e.currentTarget.dataset.content;
    if (!content) {
      return;
    }

    // 去掉HTML标签，获取纯文本
    const plainText = content.replace(/<[^>]+>/g, '').replace(/<br\/>/g, '\n');

    wx.setClipboardData({
      data: plainText,
      success: () => {
        wx.showToast({
          title: '复制成功',
          icon: 'success',
          duration: 1500
        });
      },
      fail: () => {
        wx.showToast({
          title: '复制失败',
          icon: 'none',
          duration: 1500
        });
      }
    });
  },

  onShareAppMessage() {
    return {
      title: 'AI面诊 - 让小慧为你量身定制变美计划',
      path: 'subD/zhinengti/zhinengti'
    };
  }
});
