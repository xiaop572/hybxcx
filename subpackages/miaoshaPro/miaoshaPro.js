// pages/tcxq/tcxq.js
const util = require('../../utils/util')
const {
  req
} = require('../../utils/request')

var wxParse = require("../../wxParse/wxParse/wxParse.js");
const hourMs = 60 * 60 * 1000;

function getSaleWindow(item) {
  const date = String(item.begindate ?? '').trim().match(/^(\d{4}-\d{2}-\d{2})(?:[T\s]|$)/)?.[1];
  const hour = String(item.qrwidth ?? '').trim();
  if (!date || !/^\d{1,2}$/.test(hour) || Number(hour) > 23) return null;

  const midnight = Date.parse(`${date}T00:00:00+08:00`);
  if (!Number.isFinite(midnight) || new Date(midnight + 8 * hourMs).toISOString().slice(0, 10) !== date) return null;
  return {
    start: midnight + Number(hour) * hourMs,
    end: midnight + 24 * hourMs
  };
}

Page({

  /**
   * 页面的初始数据
   */
  data: {
    item: {

    },
    imgHeight: 0,
    options: {},
    hour: "",
    minute: "",
    seconds: "",
    saleStatus: 'loading'
  },

  /**
   * 生命周期函数--监听页面加载
   */
  onLoad(options) {
    let that = this;
    if (options.fromid) {
      wx.setStorageSync('sponsor', options.fromid)
    }
    if (options.scene) {
      let arr = options.scene.split('&');
      if (arr.length < 2) {
        arr = options.scene.split('%26');
      }
      wx.setStorageSync('sponsor', arr[0]);
    }
    req({
      url: util.baseUrl + "/frontapi/api/ms/getonemiaosha",
      method: "GET",
      data: {
        id: options.id
      },
      success: res => {
        const item = res.data?.data;
        if (!item) {
          this.setData({ saleStatus: 'unavailable' });
          return;
        }
        if (item.isdelete !== 0) {
          wx.showToast({
            title: '该产品已下架',
          })
          setTimeout(() => {
            wx.switchTab({
              url: '../../pages/index/index',
            })
          }, 1000)
        }
        this.saleWindow = item.isdelete === 0 ? getSaleWindow(item) : null;
        this.setData({ item });
        if (this.countdownVisible) this.startCountdown();
        req({
          url: util.baseUrl + "/frontapi/api/hd/productview",
          method: "POST",
          data: {
            useropenid: wx.getStorageSync('openid'),
            proid: res.data.data.id
          }
        })
        wxParse.wxParse('courseDetail', 'html', res.data.data.detail, that, 5)
        wx.getImageInfo({
          src: "https://wx.pmc-wz.com/hyb/images/" + res.data.data.picurl,
          success: ress => {
            console.log("fsdf")
            console.log(ress,"Fdasf")
            wx.getSystemInfo({
              success: (result) => {
                let scrHeight = result.windowWidth / ress.width * ress.height;
                this.setData({
                  imgHeight: scrHeight
                })
              },
            })

          },
          fail(e){
            console.log(e)
          }
        })
      },
      fail: () => this.setData({ saleStatus: 'unavailable' })
    })
  },
  startCountdown() {
    this.stopCountdown();
    if (this.saleWindow !== undefined && this.updateCountdown()) {
      this.countdownTimer = setInterval(() => this.updateCountdown(), 1000);
    }
  },
  stopCountdown() {
    clearInterval(this.countdownTimer);
    this.countdownTimer = null;
  },
  updateCountdown() {
    if (!this.saleWindow) {
      this.setData({ saleStatus: 'unavailable' });
      return false;
    }
    const { start, end } = this.saleWindow;
    const now = Date.now();
    if (now >= end) {
      this.setData({ saleStatus: 'ended' });
      this.stopCountdown();
      return false;
    }

    const upcoming = now < start;
    const remaining = Math.ceil(((upcoming ? start : end) - now) / 1000);
    this.setData({
      saleStatus: upcoming ? 'upcoming' : 'active',
      hour: String(Math.floor(remaining / 3600)).padStart(2, '0'),
      minute: String(Math.floor(remaining / 60) % 60).padStart(2, '0'),
      seconds: String(remaining % 60).padStart(2, '0')
    });
    return true;
  },
  rlxkf() {
    let userInfo = wx.getStorageSync('userInfo');
    if (!userInfo) { //登录拦截
      wx.showToast({
        title: '请登录',
        success() {
          setTimeout(() => {
            wx.navigateTo({
              url: '../login/login',
            })
          }, 1000)
        }
      })
      return;
    } else {
      wx.getSetting({
        withSubscriptions: true,
        success: res => {
          if (res.subscriptionsSetting.Ix_tsFlUJyPPfeEQkqDcQPfzEQnwMeJtFqDKlMg4bhU === "accept") {
            wx.switchTab({
              url: '../lxkf/lxkf'
            })
          } else {
            wx.requestSubscribeMessage({
              tmplIds: ['Ix_tsFlUJyPPfeEQkqDcQPfzEQnwMeJtFqDKlMg4bhU'],
              success: res => {
                wx.switchTab({
                  url: '../lxkf/lxkf'
                })
              }
            })
          }
        }
      })
    }
  },
  rtest() {

  },
  /**
   * 生命周期函数--监听页面初次渲染完成
   */
  onReady() {

  },

  /**
   * 生命周期函数--监听页面显示
   */
  onShow() {
    this.countdownVisible = true;
    this.startCountdown();
  },

  /**
   * 生命周期函数--监听页面隐藏
   */
  onHide() {
    this.countdownVisible = false;
    this.stopCountdown();
  },

  /**
   * 生命周期函数--监听页面卸载
   */
  onUnload() {
    this.countdownVisible = false;
    this.stopCountdown();
  },

  /**
   * 页面相关事件处理函数--监听用户下拉动作
   */
  onPullDownRefresh() {

  },
  rbuy(e) {
    this.updateCountdown();
    if (this.data.saleStatus !== 'active') {
      const message = {
        upcoming: '秒杀活动尚未开始',
        ended: '秒杀活动已结束'
      };
      wx.showToast({ title: message[this.data.saleStatus] || '商品暂不可购买', icon: 'none' });
      return;
    }
    if (this.data.item.kc - this.data.item.sanum <= 0) {
      wx.showToast({
        title: '已售罄',
        icon: 'none'
      });
      return;
    }
    let app = getApp();
    let realinfo = wx.getStorageSync('realInfo');
    app.globalData.tc = this.data.item;
    // if (!realinfo.mobile || !realinfo.realname) {
    //   wx.showToast({
    //     title: '请先实名认证',
    //   })
    //   setTimeout(() => {
    //     wx.navigateTo({
    //       url: '../../pages/realInfo/readlInfo',
    //     })
    //   }, 2000)
    //   return;
    // }
    req({
      url: util.baseUrl + "/newapi/api/goods/prepaygoods",
      method: "POST",
      data: {
        orderTitle: this.data.item.pictitle,
        openId: wx.getStorageSync('openid'),
        ptype: this.data.item.ptype,
        proid: this.data.item.id
      },
      success: (res) => {
        if (res.data.status) {
          wx.myNavigateTo({
            url: '../../pages/jiesuan/jiesuan',
          })
        } else {
          wx.showModal({
            content: res.data.msg,
            showCancel: false
          })
        }
      }
    })

  },
  /**
   * 页面上拉触底事件的处理函数
   */
  onReachBottom() {

  },
  setshare(e) {},
  /**
   * 用户点击右上角分享
   */
  onShareAppMessage(e) {
    return {
      title: "您的好友给您分享了一个产品",
      imageUrl: "https://wx.pmc-wz.com/hyb/images/" + this.data.item.picurl,
      path: '/subpackages/miaoshaPro/miaoshaPro?fromid=' + wx.getStorageSync('openid') + '&id=' + this.data.item.id,
    }
  },
  onShareTimeline(e) {
    return {
      title: "您的好友给您分享了一个产品",
      imageUrl: "https://wx.pmc-wz.com/hyb/images/" + this.data.item.picurl,
      path: '/subpackages/miaoshaPro/miaoshaPro?fromid=' + wx.getStorageSync('openid') + '&id=' + this.data.item.id,
    }
  }
})
