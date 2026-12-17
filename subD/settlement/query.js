function queryFees(e) {
  const values = e.detail.value
  const name = String(values.name || '').trim()
  const phone = String(values.phone || '').trim()
  if (!name) {
    wx.showToast({ title: '请输入姓名', icon: 'none' })
    return
  }
  if (!phone) {
    wx.showToast({ title: '请输入手机号', icon: 'none' })
    return
  }
  if (!/^1\d{10}$/.test(phone)) {
    wx.showToast({ title: '请输入正确的手机号', icon: 'none' })
    return
  }
  wx.showToast({ title: '暂时没有查到费用', icon: 'none', duration: 2000 })
}

module.exports = { queryFees }
