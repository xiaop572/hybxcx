// app.js 1111
const util = require('./utils/util');
const {
  req
} = require("./utils/request");
! function () {
  var PageTmp = Page;
  Page = function (pageConfig) {
    // 设置全局默认分享
    pageConfig = Object.assign({
      onShareAppMessage: function () {
        return {
          title: "慧医宝",
          path: '/pages/index/index?fromid=' + wx.getStorageSync('openid')
        };
      }
    }, pageConfig);
    PageTmp(pageConfig);
  };
}();

App({
  onLaunch(options) {
    wx.cloud.init({
      env: "cloud1-0ghzwmvh6f1ef56d",
    });
    util.init() //初始化实用工具
    // 展示本地存储能力
    const logs = wx.getStorageSync('logs') || []

    if (options.fromid) {
      wx.setStorageSync('sponsor', options.fromid)
    }

    logs.unshift(Date.now())
    wx.setStorageSync('logs', logs)
    this.refreshSession().then(openid => {
      if (!openid || !wx.getStorageSync('userInfo')) return
      req({
        url: util.baseUrl + "/newapi/api/WechatUser/getqrinfo",
        autoPromptLogin: false,
        data: { openid },
        success: res => {
          if (res.data && res.data.code != 14007 && res.data.data) {
            wx.setStorageSync('qrinfo', res.data.data)
          }
        }
      })
    })

    wx.onAppRoute(route => {
      // 上报等启动登录完成，避免冷启动时同时发起两次 wx.login。
      Promise.resolve(this.sessionPending).then(() => {
        const openid = wx.getStorageSync('openid')
        if (openid) {
          this.reportPageView(route, openid)
          return
        }
        wx.login({
          success: res => {
            wx.request({
              url: util.baseUrl + '/aiapi/api/WechatUser/getopenid',
              data: { id: res.code },
              success: res => {
                if (res.data && res.data.data) {
                  wx.setStorageSync('openid', res.data.data)
                  this.reportPageView(route, res.data.data)
                }
              }
            })
          }
        })
      })
    })
  },

  reportPageView(route, openid) {
    req({
      url: util.baseUrl + "/newapi/api/hd/jlpageview",
      method: "POST",
      autoPromptLogin: false,
      data: {
        shareopenid: wx.getStorageSync('sponsor'),
        useropenid: openid,
        pageurl: route.path,
        query: JSON.stringify(route.query)
      }
    })
  },

  refreshSession() {
    if (this.sessionPending) return this.sessionPending
    this.sessionPending = new Promise(resolve => {
      const fail = () => resolve('')
      wx.login({
        success: res => {
          if (!res.code) return fail()
          wx.setStorageSync('loginCode', res.code)
          wx.request({
            url: util.baseUrl + '/newapi/api/WechatUser/getopenid',
            data: { id: res.code },
            success: res => {
              const data = res.data
              if (res.statusCode >= 400 || !data || !data.data || data.status === false || data.code == 14007) {
                return fail()
              }
              wx.setStorageSync('openid', data.data)
              if (data.methodDescription) {
                wx.setStorageSync('token', data.methodDescription)
              }
              if (data.msg) wx.setStorageSync('sessionKey', data.msg)
              resolve(data.data)
            },
            fail
          })
        },
        fail
      })
    }).then(openid => {
      this.sessionPending = null
      return openid
    })
    return this.sessionPending
  },
  globalData: {
    userInfo: null,
    tjyy: {}, //体检预约套餐存储对象
    searchList: [], //搜索结果
    searchKey: "",
    tuiItem: {},
    yxpat_id: "",
    jumpurl: "",
    pttc: {},
    tjtjxm: []
  }
})