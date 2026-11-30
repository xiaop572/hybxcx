// Dependency-free Markdown renderer. Real-device JS runtimes can be older
// than DevTools, so a full parser must not run during app startup.
function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}

function inlineMarkdown(value) {
  var text = escapeHtml(value)
  text = text.replace(/`([^`\n]+)`/g, '<code style="background:#f0f4f8;padding:1px 4px;">$1</code>')
  text = text.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
  text = text.replace(/\[([^\]]+)\]\([^)]*\)/g, '<span style="color:#4178a8;">$1</span>')
  text = text.replace(/\*\*([^*\n]+)\*\*/g, '<strong style="font-weight:600;">$1</strong>')
  text = text.replace(/__([^_\n]+)__/g, '<strong style="font-weight:600;">$1</strong>')
  text = text.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>')
  text = text.replace(/(^|[^_])_([^_\n]+)_(?!_)/g, '$1<em>$2</em>')
  return text
}

function isOrdered(line) { return /^\s*\d+[.)]\s+/.test(line) }
function isUnordered(line) { return /^\s*[-*+]\s+/.test(line) }
function listItem(line) { return line.replace(/^\s*(?:\d+[.)]|[-*+])\s+/, '') }

function renderModelMarkdown(value) {
  var source = String(value == null ? '' : value).replace(/\r\n?/g, '\n')
  if (!source) return ''
  try {
    var lines = source.split('\n'), output = [], paragraph = [], listType = '', listItems = [], listStart = 1, codeLines = null
    var flushParagraph = function () {
      if (!paragraph.length) return
      output.push('<p style="margin:0 0 10px;line-height:1.75;">' + inlineMarkdown(paragraph.join('\n')).replace(/\n/g, '<br>') + '</p>')
      paragraph = []
    }
    var flushList = function () {
      if (!listItems.length) return
      var tag = listType === 'ol' ? 'ol' : 'ul'
      var body = listItems.map(function (item) { return '<li style="margin:0 0 6px;line-height:1.75;">' + inlineMarkdown(item).replace(/\n/g, '<br>') + '</li>' }).join('')
      output.push('<' + tag + (tag === 'ol' ? ' start="' + listStart + '"' : '') + ' style="margin:6px 0 12px;padding-left:24px;list-style-type:' + (tag === 'ol' ? 'decimal' : 'disc') + ';">' + body + '</' + tag + '>')
      listItems = []; listType = ''; listStart = 1
    }
    lines.forEach(function (line) {
      if (/^\s*```/.test(line)) {
        flushParagraph(); flushList()
        if (codeLines) { output.push('<pre style="margin:10px 0;padding:10px;background:#f4f7fa;white-space:pre-wrap;overflow-wrap:anywhere;"><code>' + escapeHtml(codeLines.join('\n')) + '</code></pre>'); codeLines = null } else codeLines = []
        return
      }
      if (codeLines) { codeLines.push(line); return }
      var heading = line.match(/^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/)
      if (heading) { flushParagraph(); flushList(); var level = Math.min(6, heading[1].length); output.push('<h' + level + ' style="margin:14px 0 8px;font-size:' + (level <= 2 ? '1.12' : '1.04') + 'em;font-weight:600;line-height:1.6;">' + inlineMarkdown(heading[2]) + '</h' + level + '>'); return }
      if (/^\s*>/.test(line)) { flushParagraph(); flushList(); output.push('<blockquote style="margin:10px 0;padding:6px 12px;border-left:3px solid #a7c6e4;color:#526b82;">' + inlineMarkdown(line.replace(/^\s*>\s?/, '')) + '</blockquote>'); return }
      var nextType = isOrdered(line) ? 'ol' : isUnordered(line) ? 'ul' : ''
      if (nextType) {
        flushParagraph(); if (listType && listType !== nextType) flushList();
        listType = nextType
        if (listItems.length === 0 && nextType === 'ol') { var marker = line.match(/^\s*(\d+)[.)]/); listStart = marker ? Number(marker[1]) : 1 }
        listItems.push(listItem(line)); return
      }
      if (!line.trim()) { flushParagraph(); flushList(); return }
      if (listType && /^\s{2,}/.test(line)) { listItems[listItems.length - 1] += '\n' + line.trim(); return }
      if (/^\s*\|/.test(line) && lines[lines.indexOf(line) + 1] && /^\s*\|?\s*:?-{3,}/.test(lines[lines.indexOf(line) + 1])) {
        flushParagraph(); flushList()
        var header = line.split('|').slice(1, -1).map(function (cell) { return '<th style="padding:6px;border:1px solid #dce6ef;text-align:left;">' + inlineMarkdown(cell.trim()) + '</th>' }).join('')
        var rows = [], cursor = lines.indexOf(line) + 2
        while (cursor < lines.length && /^\s*\|/.test(lines[cursor])) {
          rows.push('<tr>' + lines[cursor].split('|').slice(1, -1).map(function (cell) { return '<td style="padding:6px;border:1px solid #dce6ef;text-align:left;">' + inlineMarkdown(cell.trim()) + '</td>' }).join('') + '</tr>'); cursor++
        }
        output.push('<table style="width:100%;border-collapse:collapse;margin:10px 0;font-size:0.92em;"><thead><tr>' + header + '</tr></thead><tbody>' + rows.join('') + '</tbody></table>')
        for (var skip = lines.indexOf(line) + 1; skip < cursor; skip++) lines[skip] = ''
        return
      }
      flushList(); paragraph.push(line)
    })
    if (codeLines) output.push('<pre style="margin:10px 0;padding:10px;background:#f4f7fa;white-space:pre-wrap;overflow-wrap:anywhere;"><code>' + escapeHtml(codeLines.join('\n')) + '</code></pre>')
    flushParagraph(); flushList()
    return '<div style="white-space:normal;overflow-wrap:anywhere;line-height:1.75;">' + output.join('') + '</div>'
  } catch (error) { return escapeHtml(source).replace(/\n/g, '<br>') }
}

module.exports = { renderModelMarkdown: renderModelMarkdown }
