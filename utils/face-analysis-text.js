function formatAssistantText(value) {
  return String(value === undefined || value === null ? '' : value)
    .replace(/(?:阿里(?:云|巴巴)?(?:的|旗下)?\s*)?(?:通义\s*)?千问|通义/g, '小慧')
    .replace(/\bqwen[a-z0-9]*(?:[._-][a-z0-9]+)*\b/gi, '小慧')
}

// Keep anatomical names while hiding references to the disabled landmark map.
function stripFaceLandmarkReferences(value) {
  return formatAssistantText(value)
    .replace(/(?:64|68)\s*(?:个)?(?:关键)?点位?图/g, '面部分析图')
    .replace(/(?:第\s*)?\d+(?:\s*(?:[、,，/]|和|及|与|[-—~～至到])\s*\d+)*\s*(?:号(?:关键)?点(?:位)?|号?关键点|号?点位)(?:\s*(?:对应的?|附近的?|所示的?))?/g,
      (match, offset, source) => /^(?:外轮廓|鼻|下庭|上庭|中庭|轮廓|眉|额|眼|颧|面|口|唇|下颌|下巴|颏|颊|中轴)/.test(source.slice(offset + match.length).replace(/^\s+/, '')) ? '' : '相关部位')
}

function isFaceConcernIssue(item) {
  if (!item || (item.status && item.status !== 'concern')) return false
  const title = String(item.title || item.issue || item.label || '').trim()
  return !!title && !/未见(?:明显|明确)?(?:问题|异常)|无(?:明显|明确)(?:问题|异常)|外观观察$|需进一步确认$|无法判断$/.test(title)
}

module.exports = { stripFaceLandmarkReferences, isFaceConcernIssue, formatAssistantText }
