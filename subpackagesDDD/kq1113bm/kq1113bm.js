const { req } = require('../../utils/request')
const util = require('../../utils/util')

const ACTIVITY_NAME = '诺贝尔种植沙龙暨口腔健康科普讲座'

Page({
  data: {
    bannerUrl: util.externalUrl + '/kq1113banner.jpg',
    xinmin: '',
    mobile: '',
    attendeeCount: '',
    isSubmitting: false,
    submitted: false
  },

  handleInput(e) {
    const field = e.currentTarget.dataset.field
    if (this.data.isSubmitting || this.data.submitted ||
        ['xinmin', 'mobile', 'attendeeCount'].indexOf(field) === -1) return
    this.setData({ [field]: e.detail.value })
  },

  submitRegistration() {
    if (this.data.isSubmitting || this.data.submitted) return

    const xinmin = this.data.xinmin.trim()
    const mobile = this.data.mobile.trim()
    const attendeeCount = this.data.attendeeCount.trim()

    if (!xinmin) {
      wx.showToast({ title: '请填写姓名', icon: 'none' })
      return
    }
    if (!/^1[3-9]\d{9}$/.test(mobile)) {
      wx.showToast({ title: '请填写正确的手机号', icon: 'none' })
      return
    }
    if (!/^[1-9]\d*$/.test(attendeeCount)) {
      wx.showToast({ title: '到场人数请填写正整数', icon: 'none' })
      return
    }

    this.setData({ xinmin, mobile, attendeeCount, isSubmitting: true })
    req({
      url: util.baseUrl + '/newapi/api/xys/tjzhengji',
      method: 'POST',
      data: {
        mobile,
        xinmin,
        cardno: '',
        // 报名接口沿用 sex 字段保存到场人数。
        sex: attendeeCount,
        xiangmu: ACTIVITY_NAME
      },
      success: res => {
        const result = res.data || {}
        if (res.statusCode >= 200 && res.statusCode < 300 && result.status === true) {
          this.setData({ submitted: true })
          wx.showModal({
            title: '报名成功',
            content: '您的报名信息已提交。',
            showCancel: false
          })
          return
        }
        wx.showToast({
          title: typeof result.msg === 'string' && result.msg ||
            (typeof result.data === 'string' && result.data) || '报名失败，请重试',
          icon: 'none'
        })
      },
      fail: () => {
        wx.showToast({ title: '网络异常，请稍后重试', icon: 'none' })
      },
      // 包括公共请求封装拦截登录的情况，都恢复按钮状态。
      complete: () => {
        this.setData({ isSubmitting: false })
      }
    })
  },

  onShareAppMessage() {
    return {
      title: ACTIVITY_NAME,
      path: '/subpackagesDDD/kq1113bm/kq1113bm'
    }
  }
})
