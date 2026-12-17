// pages/login/login.js
const util = require('../../utils/util')
const { req, invalidateLoginPrompts } = require('../../utils/request')

function requestLoginData(endpoint, data) {
  return new Promise((resolve, reject) => {
    // 二维码信息仅用于展示，获取失败不影响已通过的身份验证。
    const fail = error => endpoint === 'getqrinfo' ? resolve(null) : reject(error)
    req({
      url: util.baseUrl + '/newapi/api/WechatUser/' + endpoint,
      method: endpoint === 'gettoken' ? 'POST' : 'GET',
      autoPromptLogin: false,
      data,
      success: res => {
        const body = res.data
        if (res.statusCode === 401 || (body && body.code == 14007)) {
          reject(new Error('登录凭证已失效'))
          return
        }
        if (res.statusCode >= 400 || !body || body.status === false) {
          fail(new Error('登录请求失败'))
          return
        }
        resolve(body.data)
      },
      fail
    })
  })
}

Page({
  data: {
    loggingIn: false
  },

  getUserInfo() {
    if (this.data.loggingIn) return
    this.setData({ loggingIn: true })
    wx.getUserProfile({
      desc: '一键授权登录',
      success: res => this.login(res.userInfo),
      fail: () => {
        if (!this.unloaded) this.setData({ loggingIn: false })
      }
    })
  },

  async login(userInfo) {
    if (this.unloaded) return
    try {
      const app = getApp()
      if (app.sessionPending) {
        await app.sessionPending
      } else if (!wx.getStorageSync('openid') || !wx.getStorageSync('token')) {
        await app.refreshSession()
      }
      if (this.unloaded) return
      const openid = wx.getStorageSync('openid')
      if (!openid || !wx.getStorageSync('token')) throw new Error('获取登录信息失败')

      // 保留原有的微信资料提交，登录凭证统一读取小程序缓存。
      await requestLoginData('gettoken', {
        ...userInfo,
        gender: String(userInfo.gender),
        js_code: '',
        openid
      })
      if (this.unloaded) return
      const token = wx.getStorageSync('token')
      if (!token) throw new Error('获取登录凭证失败')
      const realInfo = await requestLoginData('getuserinfo', { openid, token })
      if (this.unloaded) return
      if (!realInfo) throw new Error('获取用户信息失败')

      const qrinfo = await requestLoginData('getqrinfo', { openid })
      if (this.unloaded) return
      wx.setStorageSync('userInfo', userInfo)
      wx.setStorageSync('realInfo', realInfo)
      if (qrinfo) wx.setStorageSync('qrinfo', qrinfo)
      wx.setStorageSync('isLogin', true)
      this.returnAfterLogin()
    } catch (error) {
      if (this.unloaded) return
      this.setData({ loggingIn: false })
      wx.showToast({ title: '登录失败，请重试', icon: 'none' })
    }
  },

  returnAfterLogin() {
    const pages = getCurrentPages()
    let delta = 1
    while (delta < pages.length && pages[pages.length - 1 - delta].route === 'pages/login/login') {
      delta++
    }
    const goHome = () => wx.switchTab({
      url: '/pages/index/index',
      fail: () => {
        if (this.unloaded) return
        this.setData({ loggingIn: false })
        wx.showToast({ title: '登录成功，请手动返回', icon: 'none' })
      }
    })
    if (delta >= pages.length) {
      goHome()
      return
    }
    wx.navigateBack({ delta, fail: goHome })
  },

  onUnload() {
    this.unloaded = true
    invalidateLoginPrompts()
  }
})