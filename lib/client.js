/**
 * dsh-plugin-local-llm 客户端半（零构建）
 *
 * 设置页「本地模型」采用“分组入口 → 子页”的信息架构：
 *   模型与加载 / 下载模型 / 下载源 / 生成 / 性能与资源 / 本地服务 / 接入 Harness / 关于
 * 数据仍然走插件自建路由 /api/local-llm/config。
 */
window.__ModuleLoader__.load({
  id: 'dsh-plugin-local-llm',
  factory: function (require) {
    var module = { exports: {} }
    var exports = module.exports
    var React = require('react')
    var h = React.createElement

    // 只在插件页面内给按钮加按下反馈，避免影响 Harness 其它按钮。
    ;(function () {
      var styleId = 'dsh-local-llm-press-style'
      if (!document.getElementById(styleId)) {
        var st = document.createElement('style')
        st.id = styleId
        st.textContent = [
          '.dsl-local-llm button{position:relative;overflow:hidden;',
          'transition:transform .12s ease,filter .12s ease,box-shadow .12s ease;',
          '-webkit-tap-highlight-color:transparent}',
          '.dsl-local-llm button:hover{filter:brightness(1.045)}',
          '.dsl-local-llm button:focus-visible{outline:2px solid var(--dsl-llm-primary, #4d6bfe);outline-offset:2px}',
          '.dsl-local-llm button:disabled,.dsl-local-llm button[aria-disabled="true"]{',
          'opacity:.52;cursor:not-allowed;filter:none;transform:none}',
          '.dsl-local-llm button[data-dsl-busy]{opacity:.72;cursor:progress;pointer-events:none}',
          '.dsl-local-llm button[data-dsl-busy]::before{content:"";display:inline-block;',
          'width:9px;height:9px;margin-right:6px;vertical-align:-1px;border-radius:50%;',
          'border:2px solid currentColor;border-right-color:transparent;',
          'animation:dsl-btn-spin .7s linear infinite}',
          '@keyframes dsl-btn-spin{to{transform:rotate(360deg)}}',
          '@media (prefers-reduced-motion: reduce){',
          '.dsl-local-llm,.dsl-local-llm *{animation-duration:.01ms!important;animation-iteration-count:1!important;',
          'transition-duration:.01ms!important;scroll-behavior:auto!important}',
          '.dsl-local-llm button:active,.dsl-local-llm button.dsl-pressed{transform:none!important}}',
          '.dsl-local-llm button:active,.dsl-local-llm button.dsl-pressed{',
          'transform:scale(.955);filter:brightness(.93);',
          'box-shadow:inset 0 1px 4px rgba(0,0,0,.14)}',
          '.dsl-local-llm button.dsl-pressed::after{content:"";position:absolute;inset:-2px;',
          'border-radius:inherit;pointer-events:none;',
          'background:radial-gradient(circle at 50% 50%,rgba(77,107,254,.26),rgba(77,107,254,0) 68%);',
          'animation:dsl-ripple .3s ease-out}',
          '@keyframes dsl-ripple{from{opacity:.9;transform:scale(.55)}to{opacity:0;transform:scale(1.3)}}',
          // C10-002：焦点环覆盖输入框、下拉、链接，offset 保证不被 overflow 裁掉。
          '.dsl-local-llm :focus-visible{outline:2px solid var(--dsl-llm-primary, #4d6bfe);outline-offset:2px;border-radius:4px}',
          '.dsl-local-llm input:focus-visible,.dsl-local-llm select:focus-visible,.dsl-local-llm textarea:focus-visible{',
          'outline:2px solid var(--dsl-llm-primary, #4d6bfe);outline-offset:2px}',
          // C10-006/007：大字号与高对比可手动切换；大字号用 zoom，780px 内容在 1280 宽屏仍不横向溢出。
          '.dsl-local-llm.dsl-large,html.dsl-large .dsl-local-llm{zoom:1.15}',
          '.dsl-local-llm.dsl-contrast,html.dsl-contrast .dsl-local-llm{filter:contrast(1.14) saturate(1.05)}',
          '.dsl-local-llm.dsl-contrast *,html.dsl-contrast .dsl-local-llm *{border-color:currentColor!important}',
          // C10-008：手动“减少动画”与系统 prefers-reduced-motion 同效。
          '.dsl-local-llm.dsl-reduce-motion,.dsl-local-llm.dsl-reduce-motion *,html.dsl-reduce-motion .dsl-local-llm,html.dsl-reduce-motion .dsl-local-llm *{animation-duration:.01ms!important;',
          'animation-iteration-count:1!important;transition-duration:.01ms!important;scroll-behavior:auto!important}',
          // C10-015：RTL 预留；布局本身用 flex，不写死 left/right。
          '[dir="rtl"] .dsl-local-llm{text-align:right}',
          '[dir="rtl"] .dsl-local-llm .dsl-arrow{transform:scaleX(-1)}',
        ].join('')
        document.head.appendChild(st)
      }
      if (!window.__dslLocalLlmPressBound) {
        window.__dslLocalLlmPressBound = true
        document.addEventListener('pointerdown', function (e) {
          var b = e.target && e.target.closest && e.target.closest('button')
          if (!b || !b.closest('.dsl-local-llm')) return
          window.__dslLastBtn = b
          window.__dslLastBtnAt = Date.now()
          b.classList.remove('dsl-pressed')
          void b.offsetWidth
          b.classList.add('dsl-pressed')
          setTimeout(function () { b.classList.remove('dsl-pressed') }, 320)
        }, true)
        // 忙碌按钮不再接受第二次点击；状态由 useRunner 统一维护。
        document.addEventListener('click', function (e) {
          var b = e.target && e.target.closest && e.target.closest('button')
          if (!b || !b.closest('.dsl-local-llm')) return
          if (b.getAttribute('data-dsl-busy')) {
            e.preventDefault()
            e.stopImmediatePropagation()
          }
        }, true)
      }
    })()

    // 对话框本地创作：进度做成消息流里的「思考」折叠块，浅蓝配色。
    ;(function () {
      var id = 'dsl-local-llm-media-style'
      if (document.getElementById(id)) return
      var st = document.createElement('style')
      st.id = id
      st.textContent = [
        '.dsl-media-shimmer{background:linear-gradient(110deg,rgba(255,255,255,0) 20%,rgba(255,255,255,.56) 45%,rgba(255,255,255,.18) 58%,rgba(255,255,255,0) 76%);',
        'background-size:240% 100%;animation:dsl-media-shimmer 2.2s linear infinite}',
        '@keyframes dsl-media-shimmer{from{background-position:120% 0}to{background-position:-120% 0}}',
        '.dsl-media-think-host{position:relative;z-index:1;padding:2px 0 18px}',
        '.dsl-media-think{width:100%;box-sizing:border-box;border-radius:14px;overflow:hidden;',
        'background:linear-gradient(155deg,rgba(244,250,255,.97),rgba(232,245,255,.95) 62%,rgba(248,252,255,.98));',
        'border:1px solid rgba(105,163,212,.24);box-shadow:0 1px 2px rgba(24,76,120,.04);',
        'color:#184a6f;font-size:12px;line-height:1.55}',
        '.dsl-media-think[data-status="running"]{border-color:rgba(94,158,213,.32)}',
        '.dsl-media-think[data-status="done"]{border-color:rgba(94,158,213,.28)}',
        '.dsl-media-think[data-status="error"]{background:linear-gradient(155deg,rgba(255,248,244,.98),rgba(255,239,232,.96));border-color:rgba(210,133,92,.30);color:#7b3d1e}',
        '.dsl-mt-head{display:flex;align-items:center;gap:8px;min-height:38px;padding:7px 12px;cursor:pointer;',
        'user-select:none;-webkit-user-select:none;outline:none}',
        '.dsl-mt-head:hover{background:rgba(255,255,255,.35)}',
        '.dsl-mt-icon{display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px;border-radius:6px;',
        'color:#3f8bc8;background:rgba(255,255,255,.55);flex:none}',
        '.dsl-mt-title{font-size:12.5px;font-weight:620;letter-spacing:.01em;white-space:nowrap;color:#174a70}',
        '.dsl-mt-sep{width:1px;height:12px;flex:none;background:linear-gradient(180deg,rgba(92,148,192,0),rgba(92,148,192,.55),rgba(92,148,192,0))}',
        '.dsl-mt-sum{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11.5px;color:#5b829e}',
        '.dsl-mt-right{display:inline-flex;align-items:center;gap:8px;flex:none}',
        '.dsl-mt-live{font-size:10.5px;color:#3f8bc8;font-variant-numeric:tabular-nums}',
        '.dsl-mt-chev{width:16px;text-align:center;font-size:13px;line-height:1;color:#78a0bb;flex:none;transition:transform .16s ease}',
        '.dsl-mt-close{border:0;background:transparent;padding:0 2px;color:#6f91a8;font-size:11px;cursor:pointer}',
        '.dsl-mt-close:hover{color:#2f6c96}',
        '.dsl-mt-body{padding:0 12px 12px}',
        '.dsl-mt-bar{height:5px;border-radius:999px;overflow:hidden;background:rgba(157,197,228,.40);position:relative}',
        '.dsl-mt-fill{display:block;height:100%;width:2%;border-radius:999px;',
        'background:linear-gradient(90deg,#3d8fd0,#79bcec);transition:width .7s ease;box-shadow:0 0 10px rgba(88,163,220,.35)}',
        '.dsl-media-think[data-warming="1"] .dsl-mt-fill{width:42%!important;animation:dsl-mt-warm 1.5s ease-in-out infinite}',
        '@keyframes dsl-mt-warm{0%{transform:translateX(-130%)}50%{transform:translateX(135%)}100%{transform:translateX(-130%)}}',
        '.dsl-mt-meta{display:flex;align-items:baseline;gap:9px;margin-top:8px;white-space:nowrap}',
        '.dsl-mt-pct{font-size:15px;line-height:1;font-weight:700;color:#1c5f8d;font-variant-numeric:tabular-nums}',
        '.dsl-mt-elapsed{font-size:11px;color:#5d829b}',
        '.dsl-mt-spec{margin-left:auto;font-size:10.5px;color:#6d90a8}',
        '.dsl-mt-log{margin-top:7px;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:10.5px;line-height:1.5;',
        'color:#6f8ea3;max-height:34px;overflow:hidden;word-break:break-all}',
        '.dsl-mt-foot{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-top:9px;font-size:10px;color:#7c9aae}',
        '.dsl-mt-hint{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
        '.dsl-mt-media{margin-top:2px;border-radius:10px;overflow:hidden;background:rgba(255,255,255,.55);border:1px solid rgba(120,170,210,.16)}',
        '.dsl-mt-img{display:block;width:100%;max-height:300px;object-fit:contain;background:#fff}',
        '.dsl-mt-video{display:block;width:100%;max-height:260px;background:#0b1624}',
        '.dsl-mt-file{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-top:8px;font-size:10.5px;color:#6f91a8}',
        '.dsl-mt-name{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
        '.dsl-mt-download{color:' + BRAND + ';text-decoration:none;white-space:nowrap;flex:none}',
        '.dsl-mt-error{font-size:12px;line-height:1.55;color:#8a3f1d;word-break:break-word}',
        // 深色主题：媒体思考卡不再是一块发光的浅色面板；颜色跟系统主题走。
        '@media (prefers-color-scheme:dark){',
        '.dsl-media-think{background:linear-gradient(155deg,rgba(25,35,48,.96),rgba(20,30,44,.96));border-color:rgba(94,158,213,.28);color:#cfe6ff}',
        '.dsl-mt-head:hover{background:rgba(255,255,255,.06)}',
        '.dsl-mt-title{color:#dcefff}.dsl-mt-sum{color:#9fc0d8}.dsl-mt-pct{color:#8dccff}.dsl-mt-elapsed,.dsl-mt-spec,.dsl-mt-hint,.dsl-mt-log{color:#8fa9bd}',
        '.dsl-mt-media{background:rgba(255,255,255,.04);border-color:rgba(120,170,210,.20)}.dsl-mt-img{background:#0b1624}',
        '.dsl-media-think[data-status="error"]{background:linear-gradient(155deg,rgba(48,30,26,.98),rgba(42,26,22,.96));color:#ffd7c2}',
        '}',
      ].join('')
      document.head.appendChild(st)
    })()

    var CONFIG_URL = '/api/local-llm/config'
    var WRITE_STATUS_URL = '/api/local-llm/write-status'
    var NS = 'local-llm'
    // C9-001：颜色先集中到 C；页面/宿主可以用 --dsl-llm-* 覆盖，不改业务组件。
    var C = {
      primary: 'var(--dsl-llm-primary, #4d6bfe)',
      accent: 'var(--dsl-llm-accent, #12b2a6)',
      success: 'var(--dsl-llm-success, #22a06b)',
      warning: 'var(--dsl-llm-warning, #d9911f)',
      danger: 'var(--dsl-llm-danger, #e5484d)',
      text: 'var(--dsl-llm-text, var(--dsw-alias-label-primary, #26364f))',
      onPrimary: 'var(--dsl-llm-on-primary, #fff)',
      surfaceSolid: 'var(--dsl-llm-surface-solid, #fff)',
      surfaceGlass: 'var(--dsl-llm-surface-glass, rgba(255,255,255,0.78))',
      overlay: 'var(--dsl-llm-overlay, rgba(15,23,42,0.42))',
      shadowCard: 'var(--dsl-llm-shadow-card, rgba(20,30,70,0.045))',
      shadowSoft: 'var(--dsl-llm-shadow-soft, rgba(20,30,70,0.06))',
      shadowKnob: 'var(--dsl-llm-shadow-knob, rgba(0,0,0,0.25))',
      textMuted: 'var(--dsl-llm-text-muted, var(--dsw-alias-label-tertiary, rgba(128,128,128,0.78)))',
      textSub: 'var(--dsl-llm-text-sub, var(--dsw-alias-label-secondary, rgba(96,96,96,0.9)))',
      border: 'var(--dsl-llm-border, var(--dsw-alias-border-l1, rgba(128,128,128,0.22)))',
      borderSoft: 'var(--dsl-llm-border-soft, var(--dsw-alias-border-l2, rgba(128,128,128,0.12)))',
      surface: 'var(--dsl-llm-surface, var(--dsw-alias-bg-layer-2, rgba(128,128,128,0.06)))',
      surfaceRaised: 'var(--dsl-llm-surface-raised, var(--dsw-alias-bg-layer-1, rgba(255,255,255,0.02)))',
    }
    function tint(color, pct) {
      return 'color-mix(in srgb, ' + color + ' ' + pct + '%, transparent)'
    }
    var BRAND = C.primary
    var TEAL = C.accent
    var GOOD = C.success
    var WARN = C.warning
    var BAD = C.danger
    var MUTED = C.textMuted
    var SUB = C.textSub
    var LINE = C.border
    var LINE_SOFT = C.borderSoft
    var SURFACE = C.surface
    var SURFACE_1 = C.surfaceRaised
    var VENDOR_LOGOS = {
      stability: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAIAAAACACAYAAADDPmHLAAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAADsMAAA7DAcdvqGQAABZsSURBVHhe7Z0JWFTX2ccx+n3NZvM1ba2xMaZp2tqmaVObqomJcYmJcd+iccWtbriBCy7gEjdQ3GNEhVkBWYZ9R4OoiEuiAmrVRqNGQRFngGGWu8w9/+85M5DaA7YoFxzk/p7n/1xm7nDPOe/73veec+6ZOx4eCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCvUGwPOEkPbfHrT3vJMrBeRutAckzeQDEqbY9uRuEozZfoIxea7FmDDLYkyYYTEmeVmMqfOsxgPLOeOxQMFomGxTRX/GB6TO4gMOr7EHFOr5gHtnpIAr2eZutlu29oRYf8mWqfAYAfC/fAn/1uU027YsXz44eY79UuJkkQvv70DyMMDwERDdE4h8Hwj5CxDSCQj5q0uhVaLv7esE7O0ERLwHRPcAYnoChj5AfD8gZSQQPkBCzGiBS51ns0aOseuPreWDz8Va11/LQEfA0patl0ID821eyetnVfbtWfPxTeJ4IHYAENMLUHcGQt4GQrsC+7oCoe8Cod0eoPfuE7uP6l0g5J2q47wDhHR2Bcr+7oChN2D4BIgcRmDwtN854CNF5+60LLfmky6EkBfZ+irIxIUU28g0Xz4jbLCtgp7dOurot4F91NFOZxLnVnW/c2USe8wQGiBdAFVnIPIDIKIXkDIWyJgnXc0PFcKvZFnfZuuv8Ij884B1eLoPfyJ2KBDxPqDq6nJA6Psusc5pVFXXoRvBvr8Bms5ATG8gYpAgZcyXTuSHVc4Fzj/PtkmhDlRUVPw2y5v/Ink0oOsGhHQFVO8DampwNxYNDNU7QFg31+XJMMVy5fB2qxfwzbNsGxUewD9SLEvSvSRzZA9gbxcgpDuBiup9glC31L+yAX1N6xrSHdjXjUDzLhDTD0iexV+6lGWdybZV4T4APJ3pZ14aPwJQ01TfHVB9AKdBQz9oioJL7wGad4ADE4CcAMuOa7j2NNv2Zg8h1nYnv7SfjvrI1Qt3Ov4JEg2E4D8DR5cAIqnsw7a/WUOdn7ddLIj62HW2qHs8maIdxZwlACH2vqwNmjV5u+3H6dg6pBug7kmg7vFkal9n4JArAD5mbdBsyd5iWRzRlziHUqzBnjQpAcDwj4zKPunTXbNvqp4Eqp50++SKjmgOLVMCwAkhlb9IW8xf0tDxc+/mob3vAIeWKwHgJG9PxZrEEUBIj5qGelJFAyBHCQAPD8s1S9vEqWKphg6RPqxpqCdVe5QM4OLoDuvquCFAKDVMn+ajPd2AQ/7NPAAIIW1SvIUy5wRJLUaSXwSqPhJUH1X/Xa37PvOR63UonYT64XPsceovJQA8PDwKYrjBMSMBVa+GMTKVuvpvennpBex5DwinC0T6A9F0/UD/+9TPpWg6D/EBsI/O59Pg7AmoewOhvaqOU31sZ4A8mpp9AABokbma08YMpIasOitllvpjIKQ3EN4HiB0GRIwWhIOrOSHRx5yW4GMNSfWzhaQvcynV1xqSMMcWEjWFCwkfzYUc+Nx+9+BKu5A4ixcixwhC+HAHkscBcXSF0QBAQ2f06JCOXro+JFB/5BJbhweJBmKzDgBCbrdJ9OHu0bMqtC9pEFHnp4wHEqaLx47ttq4qPGB/jRDSga1LbdChKf0sIbYO3x0zdbiQUtHlRq4UlLvdHmSYadmaudJ+yzBNKI8cQ5A8CtB9CGg+BELp5YOW/wndPrhte7o38wA4l3Xv9/s/ExzONPqJvKLGp8eNmiAhP7wyECiRfSEGYHqBEPLTa0fNQwu0juVfBdpPJM92FMVOAKIGApo+QEgfVyCw9aPa+wGQs4IGgNg8A6Aw3r42bgxB6Mc1jVNf0RFF3ETJUZhQMZktt6GglzQAz54/UDk27wtJlbVQvJYwAYjo5+p7VLfTGRB9gb3dm3kAJC+1bowZUeU0aiSZFPoxgWEUcHBb5QK2zMaEBkN+fPmodH9LeOIsh2gYVjXU7StB1Y9gbw8gZ1UzvgToRljXxgyp6cD6StOXIHmxcIUQ8hxb5uOitLj87TM6QZ+yQHRED68aBTT3AMheIV7UfgyoB8gnGgBxo4Hs7ZU+bHnuQJmlrNPxPVxEzCSBhNJLQHPuBGavEC3OsfQAIps0NACmOMpuFlb+iS3PnTh/+F7nBG/7Py7vBUROHMjubxakLxBNmr6AhvaYZVIEndiZzhWyZbkjgO2V26dJUGkR15Hd1yxInSvJHgBh/YFDgfwFtiwFNyRpjmSi12z1IPmkHwAc/UIJgCZBmrdkUvUH1IPlk34gkOpvP8eWpeCGZC51lKnpHMAQIp/6A6k+YqW1wtqFLU/BzTiy0VHmnLIdKp9UQwDDaCA3xJbElqfgZsTO5PZGfVrlvCHySEWDYJCESE/RcXi3eTpbpoIbkbjIviFuLA0AAvUw+aQaJkEzBNg/HjgQYA8gxPoyW7aCG5C/37YifiIhTscNbwANBmLHAyl+vPFsvH2D8lgXN+NcXPmvIybykjN1D5NkEoGKOn+Y5AyCUJpdBgLxU4B4b6H0xBfSruLj4ieEmH/O1kehkaFOSFxiK9YMBjQjAM3wBhA9Lr3jOBSg5cRNAOJmAEmLuFvHd4hhBcmWxXwR6UTv7bP1U2gEsrfZ9lGnqGlnsIGlodsRQOgwQDMUMIwFYjyB1EVA2jLpcsZGq+a4Gj0IqXyDradCA3H5VOWHhlm041bTYY2i4UAInUAaDkSNBuKmAXELeVtGIHf06F5+SsVNrh+Ap9h6K8gEXUWTuIzLjPoMUI98nCLObegI2n8A9o8CDJOBNF/gcKB44YxO2nzlhKU/gJZsGxTqydmYyh6x01zpWTPKfUQzRMgQIGwEYJgIxM0Ckn3FqwnL7QFX0xzeZTfFXoR8/wzbHoVHIHurLcswDtCOItB+BreShmanUcTZmQz7FIgZD6TNBuLnS0hfY7t6YhdZc/2U8K47rUBqctzOt/8qaTF/L6wWB7ijaIeSBoRuBJDwdyBmpkRS/IVLp8L4HcXfl/+NbZ9CHShIs85KnAdoRtY0uHuKZivivFxoRwL6T4GkaUDsQp5kBdnDL+Twf2HbqPBfSNtYNt8wFaCZQEefCdjERAOD9h0MnkDMLEnMXGfXXs4te4ttp8J/INav0jt2KqCjxhxHoBmLJiV1lWjfgXYeY31E8aRW0BJysTXbVoUHkLS+zCdudtUZNZb8YNSmJwL1KCB6CpC1lrt67lDFALatCg/geGTZgqTFghBefXaNa7pSjwEixwMR03kuV29bpMwn1JGvsyrfTF4tfk3PoLDRVQYdT6AZT7dNTHSYOxrIWAjk7LVEAiuVGca6AES3zFNbVmT4SWbaN9DS1EoNOqEJyhNQjQaSZgJfBVn3s21V+A8UXeM6Zm8Xd8YvcFQYpgGaMVWB4EmgbmJSjSXOmcXDu7gI+msnbFsV/gO3Cip+lxPM70xZKZrjvIBwTyCU9hE8Ac3EpqPQcXQBK3A83PIF20aFOlDBVfzuZITD86utjtNJfkDsLCBsAqAaU5VuazG6u0k7AYj0Em1nYyv6s+1TqCPA+f+13sBfTxu4Xdk7HIWp/qIUOweInwXoqjtgbhoQ6omAfjyQsdHG2+32X7FtU3hI6HfyCSGvX8i0zj2+m+zICOS+i/OVLAnewP4pgHY8oKsKBu0k4haifRjaH8jeZ9vKtkehnhBy78fWG6TdN+mWRUf2cRnpaxwlUXMA2nfQ0z4DzQ4TCbSTazqm8SRB6wlEL+QtxRdsdXp+kcIjQghpXXDAOjh3n7g1LUC8mrgMMHgBYZNcWUHlSaCZDGgm023jST2JOOuRud22ja2zQgNBZ+O+v2Adkp/If5H7pZgfuchuS1wI7J8GhE0GVPRSMaXxRLNA4ireXF5e/jpbV4VG4M6dyj9dynDMPBnGH03w575N8ad39IDwyYB6EqClk1ANKM0kIG0JkJ9SsZCtm0IjQwj58a0C0jsv0hKRstZxLdkXCKs+U/9e03lySDeVIPzvQM4+2wkArdg6KTwmAPPP/pnDLc7Y6LgW5QVoaR+BnrENIN1kIH4FX0J/MY2th8JjhpDyF1PW2bbGe1dnAuLKBjJKPRlIXy2Jdy5WjmHLV3ATkjfYQgzzqMMIdNMhq2gWSF0G5IUr32x2W6yl1nYpa4RyPT1rZ8is6UCcN5C52baILVfBjUjZZN4cMxfQzJBfYTOArw3KY27cmjMxFs9UP0A9HdDOJLIqfAZwRCNcZMt84jh/WPBi32sqlF4RZmZvBFRTazqwvgqni0V2OZ78J52lb3YgZoVxDft+U6C0tLRd9BLxjn4WoJlFZFX4LCBrZzMIgOS1DnPkHOBkuHiEkHtN7jEuem/xejhduUznBmRUhBeQ/WXjBwC9k2q9cHaIEBPhVTJ/vlfpmDFepVOnell3BnuVZ2WNpPvZ/6kXqQGSUTcDSFgMpG4UL5xNNzaZ7+XDZHohytdxiwaAzktehXsBuTr7ZbbMhoI7lDHA4um5pahXz6KyN96A9NqvILRpA/HFFyH87GcQ27+C8ldfhemtt4pKhg47cidwwzIT8Ap7nIcmNdBhoinUGfWzgajlAleYadtLZ97Yz7obxRf4cQcCiKSZCehoEMio/XOAU9HccbZMuSk9fbq3efKUA+VvvAH+uedQ5uGBux4euFOL6Pt0v8XDA/xLL+Fuz16msl27NgD4H/a4dSY5UDJpaQDMIdDMIaB/p6wEsoOlwot5lWPZz7sT2SHmZQlLAQ29BNC6y6XZBPG+QOIG+0y2TLmgz2SoCAlZX/Lmn6x8y5YoqcXh/00mephXOqC4b9/E22W3X2XLqBPJGyWTM+3NJT9I40UQ5Q1EL5eQsoULPZvOu91lgS4ySQ7kr4fN+Ve95ZLGC0hbDeRFWWez5coBIeRH97ZuCccf/uB0IuvYuup21dbSqhUqPxtdXl703cP/5kHqJofJmfbuM4B+btVrumrHFzCskLj4QE51IYfrR8g/f8Qe43GQF2U3xC2BM2uxDqy3ZgMpnzvsNwstDbJI9O6uXUH49etO5z3Kmc+KHqOcXh48x9nsdvvDZYK0TQ6Tfg6gn/dghc0FDAuA9HVA2g7bufOZjmkcZ/4De6zGgH65M0/HLY3wdog6Wr/5NetbX0XMA+LXOu8Gyv6todLk5B6lr//WaqzFkY+q2x5PObOBrVUrFE2YlPJQ33GoSwBUy9lRnAekrAYSA8TKQxpLXkGmw6vibsVvgCJ5hye1UHrL3vtEBJ+TuQ7O7MTWTx4RRPgAqTttqXKvB6Crn24MHHSKa9nqh/Qtp2gm4H79G5Ts3DOcLfuBPEwA0LMtbD6gdaZKYL83kLEWMKzmzYdUfNERvRh0+YRt4Y3TpB39LT+2rEeBkNLWpdftvU9EShvi13MkdjGgmiMhbD6pWT8ZRNuV9jlwJMbsy9alvhRv29bP8suXH9jLl0PmFi3wff8BZ+o8MkgLkkw0xVPHPopo8NCsQPsNcf6uy0S0H28+uFsoT95mj83caQ8qSJOCrp3hA08lG/944StbB9N3pAOx2Zy/BsqquNjW4ZjB1KEwxzo3dz8JyvzSdi1hHUGSP6Cf7XISWwc5RctIDxKk0ptlPVlb1QdCyDN3p08/UdmqVQ2nySmaBax/fAPlX5+s21oGGgDO6PcmjyRd1VbrQ6D1lqChhvR2jaWjfYEEPyBpNZC6HohYwktR/qIQt04QkoJ4IW2bXUjbzgkZOwUhfScvpGzlhNh1nBC+jBfiVwKJK4EweumhZyY942spX24ZfJ3pP4W1U30pKSl5vvhvnS2l9/XeG0qOF17A3bnzNrF1qJW0zZJJ6w1oF9RPugfIud8HzsDQ+wA6Wha9jNDnENFbuYzoPufnfFz/92/HaWBp5tFvBwFXvpZ//F+ekjiy8uWX+YZM/9Wyt2yJ4rf+qmbrUCtpWyQTNbh+oaIIbyBrL3cdKP8Ja6f6cnfDuhWOtm1rOKshdI8OCwcPNrN1qJX0rZJJv6CmMZqbwnwAwyoHjiaZ3mNtJAcln37qK7zwQg1nNYRoAJi6vlvG1qFWaAA40+wi0mylXUiQsAI4EFqZwdpHLoo++shXbP18DWc1hOgcg/GtTia2DrWSQTPAQkC3uPkqwheI2yiUXLlQ8RvWPnJxe+jgRssANAAqOneuWwCkbZNMukWA1rd5Sr2Q3vQBzmY1zLx/NXf9l/o52rSp4ayGEB1plA8eZGPrUCup25tvAKgWACkBwCE9H8jaRW7K4+On2dq3d8gx9//fZH2qJUre75XI1qFW0nZIJj1NhUtIs5JmEUHsKuCbJCGfEPIiaxe5Kb9x4yfFf3yzsj53/+oqqXVrlHp6rmPrUCup2yU7zQCsgZ5U6ZdS5wNxq4HjMVw+YGnL2qQhoE8xvzPB85L5qZY1HCan6DxD6asdUBIdXrfRTG6UcCZ+FaBZAuiXPtnSUdGFHmuB00ncWUIsL7H2aEhK1m6YaG/TVpZbwA9ShYcHbn464hqA59nya8Vqtf7ysJ4rTAkE9L7UUMRpKNZ4TVU/tIUG+BIgaTOQo7ctpwtKWFs0NEXAs7e6d//W2qJFDcfJITrFLLz2Gkp0moebySTE2u6QzhZq+BwIXwbolhHol9NtE1Z1/el2CbDfj87ySdz5o5albPsbkztffjnG1O4lifbUWQfWR9T53NNPo3jhvHP0CSxsuXUi/7BtycG9kjlhHRC2HM4gCPNrolpOnG2IXgkkBQGHY8RT339f+Sbb5sdB8dKlEeTnP3fdFJIhGzid3/Ip3O3atcB642I7tryHgqvgfnssRtyRtFmsSFzvyghNLRBofanj4zcAyTu406cP2j5j2/k4IYS0KVu+NM/xizayrA3gWrTAvT//ueD62i3y9WluXeR+dzyG35mx21GRtBGIWulKpdS4enpv3s2k8yfQLnXVMz4AOBhKzp07ZN1Mn3HMts0dKCfkxcq1a+NNL7eHueosdt0mrntGoMHj+OlPYRw6tOBqYuIv2DJkgWaEM6mOCV9pHGcygoGEACB2reva6jI8oF/x79IxrxtS2uVA5Eogbj2QugvI1klnTiTbJgDf1G1FzGOmVKOZbh4w6Kq1XTvYW7R0OvVBowT6Pt1PF4Can3kOFb37oHLBglVmQhr+J3jpEqN7t0mXghzb7iwViU/9UuBjA4HkzUBCIBDmD2hpCqYB4Eeg85egX0FqOOzRRI9XdSx/QLPM5XBDAE3xBBkhjsJj8Zbdt78jXeq8FMqNoNnAsnvXwrJ+/TJud+oEa9uXQO8bCM8+C+HpZ8A/8yyE1j+G9Sf/B+PvO6Js0MCbt8Z7Li+7XtSJPVajQYj99XN5QreCQ3xwWrAYnKXhb6buEbnI9byQsQNI2QokBgGJgUA4DQqaMWiA+LtE3wtfCUTcJ/qavu/8jJ+rFx+5CkjcBKRtA6Ko04MELjtM4E7ESrHHUq1eXBE6NsaC1MbCXFjY0RwdvdS2KSj49rgxwbc/6R9cMmx4MOe/LNi4Z+cqGAwdSWOc8Q8LnU4lhLQ/faj89WsF4ur8rxCQrrUGGLbYAw5HCRdzo0RjZqhgTNolGuN38EbDVt4Ys0k0xgSKxqgAhzEqQDJGbRKNcdsEY8IXgjE9VDCeTBCNOfvF3NR9fMC3JxCQf0Ts++05W3taDlu+goKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoJCM+b/AWU2S/BlVqPhAAAAAElFTkSuQmCC',
      openai: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAIAAAACACAYAAADDPmHLAAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAADsMAAA7DAcdvqGQAADkRSURBVHhe7X0HWFXXtu597753X72v3HPPyXknFqog2KIxaowxsdLZsHtlI2XTe++9F1GqAgIqYkNBATuCBWs0KtbEGHvBEhBrssb7xlxshbX3Rmok5/B/3/xUZM4115xjzTn6+Kd/GsUoRjGKUYxiFKP4gwMAvnp0+5lrRfYG14ygnPDta3a2rc3Z+LgouexxQWLp49L0isc7yhse50WtysmNync9f/y866tXr1jMcUbxB8L1K1e+Ls9e67Mqbs3pMGncywhhIjh/7Q3iGQ5grssDcy0emI3n0k2LA+ZaHBBMtgeHL93BnxUOIeJoiHJMPF23Ydfp1jOtXAD4F+YzRjGCAAAzKIoyPtH4XWqiZ86OIH4kCGfKwXqCAMy0uGA6ng2WenywniAElqEIbCaKezZDMVgbiMBKXwDm2jRh2OiLgDtZCj5WIRDAjzi0vbxuDcArQ+azR/GRAQD/fnTXiZw0/+Udjgs8gTdxGZiP4wBrghBsjURgY8TY7D4024liYBuJwdZADBbjecCaIAbxbCcIkUS92bKqJo+iqMnMeYziI2Dv9r2LIhRxTZ4mQWA6hg1WugJgG4rBxkhINt7WUKKyuf1pLCMhsIxxLBEhKNMxXJDMVECcIu3ZwZrmAuZ8RvE7gaIo/Zo1DXWuJr7A0hWCpTYP2Go2cKibrZGEvibG04SQF1V46MGdO0uY8xvFMOLi2YsTlocVXLOf7QHm4/jANhSB7US816UqGzbQZjux95MDCcFShw9cYzsIkcQ8K19RtQjnBgD/nTnfUQwh8rNKdHxsg66wDCVgqcsHW2MJfdwTAlC/aWxDKbAnSsHWQALWemIw1+WCqTYHTMd3NZQCtHlgqScAa4Ouq8NI/Vjvm4hcDzYGYjDX4oLTYq+3TXUtDRRFmTPnPIohwsXvLqZ6WPveYenifayGk1fTkOsnR7YWD2z0xWA/2wXcTfwgiBsFUZIEiJYmQYQgHvwtQ8Hpa0/gG9uT491ChyYIlA4+xESyJ0rAYjwfnBb6QHVJzRaKoj7ppDo/Zc5/FIPA2VMXouOc0sByvIB8ycxNYG4IS18Eiz9lgfAzB7Cb7/Im2Tvzfkl6eXOSf4p93fpd9pdOXLK/98M90m6eu23fsuuEfUl6mf2GlVs2lqdW3fe0DGp3WegL1vpCWiTslRBE5MRYOo4N9nMVsG/r/mMAMI2iqP+FxHC/4/4nNZU1nywPXf7JtdZrAY9uPSptWNtgULm88pNz5859gr+DjfnOo+hCfla+jpdlwC0LLT7Y9nLP4yZY6wvAVl8AwhlySPPJhp3rdtWeP3npGwD4nwDwz8yx1QF/t729fWLz7sMZiZ7ph1AxhDwBniK2Rr0/32wcB1wWeENhUsm2itwNlzOD8jr82eEdTgs9O6RfOnS4mviAv00YSL50fLlsnmuHj0VgR5xzYseGFZs7ilPLii8cueRPvaVMmXP6h0XbrbYxIXaxrTa6IiKTMxe9e0MCwY0Ps4u6sHblem+KoowoanCLCQD/9fa129yS1PIjXmZB5L630kc+Qf0phERgoc8DziQZWOrxwGScLViO54O1rpAolqx0UNHEB6sJIrDWFYG1lgDMxrHBZJwNCKbKwc8iFAKFUb9VZFW1ntp3KpqiKG3mnP5hAAD/uTi57CLHeBlYTRAQWZy54PgzZNxwY1zNfd7WrWtoAID/yxxrsACA/3Cgtokf55Jyx+4LV7DQ5mq4EiTAMpKCtaEYkFEl0oQxPU9lY0+kG1FSGSPRSMnvoSbSQocPZuMFYKkrBJdvvCBCFnerMKk4+ebNm/9YPAUueFlulUL6pYKIW7bqFttIDFZ6QuAZ20OG//I3R/YdG3YDDkVRU8vS12XL5yqIalllTkPQ8BRBgkBG1FpHCILpcvCw8n+YG7UKT4Q/Mef0d4kHDx5MjXVKA9NxHJUFUjZk0NhGMsgOyD/46tUrNnOM4cKOqnqxi4k3IUzmnIa6EXX0BDFYjxeA9HMFJHlm3muubbZnzunvDjmReet5xjLy8sxFIV++vgD4k+0hxD5mQ1+Zu8GCoqh/21/T7BrMi/rVbFzvDCmz4RdtayglDfkHomI2Eqj8HrOhTYJcHcZCsJogBGsdEUi/dPhtQ+6m2r9byaFx5+FpbmY+7dao6FFz9LMMRMAzkkOINGYf8gnM/sOBqxd/8MmNXH3ecZEXmOlxgK2839VsGrMhj2Klj4yfgBCutZ4IbCaIwFadVbIPzVKbD7JZCkjwSj3386Wf/8ac6x8e6f455fypMmAZCugvgNEstHiQ6pn19tmzDqJ+HU7c+vHWlOUhuSv82SHA0hWDlZYQ2BNlau0OtPYQNZQCWDrWllgQOUZ2IJ7mBPLZbiD5wpm0ZXMVIPncCXiT7ImWEvkY9ElgGfZFA4l6DpQwkKGUgYdZwMnr56/zmfP+w+L+j/en+HJCXuMmd//6WdiMpWCtKwb5V4rntRvqRMy+Qwk0927M31Loxw59IppqDxbjaGUQOcrJl4/Hv/SdmtnagE+cSvDrdprvA3GOGRBkF3WiMLG0cX9Vc+PZw+cai7PKlqyIzJ/3/aHv9zfvPNxYsbyyMUKe0OhhEXjL3yICbCaIwUJHANb6aNugJQPm5r9vKDUgQQogx78A7t+4H4GMM/M9/nCoXLEpxX6uO7nvmC9tbSgBzmQZFMQWb2X2GypQFPU/Du85XhTrkvpcMt2JiGXWBgK1XyYyaDYGElgyhg3CafYQKAiHZN+M+pLUMmHH4w4BAPxH5vjqAABa3+35XliaWlEfKIq6LZvtShhMVGP3TgS4JiIwGcOGWIdk6sShEzoU9XZBX5874gAA/ydcHnOYpaN6N+JCmIxlQ5hdNPXo7qOZzL5DgYaaPbxoRfIBt6UBYDqWD1b4JRpLgKWG2UM/A/OxPGBPlkL4snhA/cPTtnZbABjUtYQEWJa9IThEHnNDNMPxvRSkhheify4l80M9iD8n/PiDm8/0mGOOeNy78dAiL66ItT6vcp8PKwzMtVTFK5a+GGQznGFLaU01APwn5hiDwZVzP5ivjCk67LTIm3zR+NXjsc56503U/SuUgqWekKicfSxDoCKnct/bV2/NlZJIJ9U5hjn+QEBR1F+KsypiY+xTwEpHCJao4lZzCinnZmUgAP4kOeRHFR/GvszxRhQoivrXtrttRlWrtxZEOiU2hojiwGmeJ9gaCsBCnw82aOLt9pL44mi2DRFEQVvbsy+Y4w0UbzrfzK6t2H0gRBBDOHXceGL0UVlk+gSiHUF4IJ3rCDGuCY0te1rMmGMONc6daF0U65xyVjTNAcy0uRqIoGt+ujxw/tYTVqUWBzLHGRGgKOq/fN9y0ak8o/JEkCASBFORC5aB2XgbsNZTMlnYGFcAboqhGBLd06qYYw4EeNVUrqiK9ucF3xfPVIDpWC6xMOJX3+O5RuhTKCamZzyKZbNcICc8/0X91l2eFEXNZY47XACAcdWra87azXYBk/FsjUTARjvEOC54s4Kft55uXcgc56Pi8unLktyYwnPupv5EPEIjic0EmqN+p+xQ81J45Fro8sDLNAgaNja4M8ftD9B59FTTqYB4t5T78tkuxPuXMFpqFpQwXwZosOGBcIodhIgjX2wrq11FURS5Yynqlz+dglO/iw4CQVHU+ANbD16Rf+kKpuM1nwT4oXCMZRDnnrKPoqj/xhzndwdFUQalqWvy4+ySwUqXC+Y6bOKWrfEFmM1ISkysscuSOn99QfGY4/cVezbv+TzDP7PZnxVKZG4U13qbA1rsbAyk4Gzi/SQ3alVex+PHkyiK+hwA/jdz7N8DFNWBPgPSXRv2nxTPdAILDUoybHhVeJgHwOnm0+nMcX5XHN9zfGFOWN5T/ILMx3LeuVozJ9xbI/Z3PQlEuyaeZY7fF1AUNb0wrrjSeakXMclaEv2CjGHOxb+jaxntZmalxwPXJb6wfvnGKxfPXZyPkUU4FsCmf/5YsrbyuXgdVGRsuMA1siN8C3FLY64Z8V3gQl7sqntoEmeONexAx8iGqn1BDt+6/4KMFTJPvX1tvTVyNxvKYWPxtmvM5/QGiqLmHKhuKg2Vxb4WTHEgwSEouqmVq40lYKmPnL0E5HNdIdUns/XsobMhyiP0Y331mnD/5591AsVRP6J/I5qVVd7HSER8EDzMg6F6Q40Fs/+wAjd/78Z9NYGsSDAbz1OdHHODkckyFGk0rVpN4IPgMyfYs/nAZuaz1AEdOOrX7BLHKhLb7b50AdOxPGI7YI5LP5u2wZuP5xCTa5Ag6lxtab0bmlwpiprHHLs/oCjKhKKoScyfDxVaDhz39zQPBEs1IjM2dIuzmiCG9ICcXcy+wwY0zNSW19c4f+0FJmNtaUcINZNj4WmAFrGJEjAjR7IEHOZ7Ags9cpX/3/W7lvo8kM91g1Cn2PnM5zGBX2phdGm120JfMBvLoZ06jbtz9l1WOGN0LpGAqRYfeFPsIVgU+XZ35b4dg/3SUQN36dSlpVnBK/asCCyCNM8VTyuyN+Shpo/5u0OBGI+kDXi6oWcy7RXdk7jNtPgQKU16+cvDX4ZdXCWyfV3VrhqHbz3BZByn9yPfWAKm2jzgTJSDr00oZIfn1dWW1+Uv+9blNzMdDvGoeUcAujxw+sYT8hNKlzKfycTW8lo3D5MAYojh4D3PfG6Xdw568+Dmu5j5UaWp5Zvb2toGpb1DvHrVabUxb2udp1UgsCYKYdHfbMBsPB/4M5ZBlHPi86b6YxkohaCNYai48+ONx6c5LfR8ZK0nUMtbWejxwWWBL2wr3RE27LzLge0Hk/xZkeTL17j5XTI1MmJOCz2gIKZk353Ld1hK3fX63C378bjvfmSjCOi8wAtKM8o/SAB+0mBP8XRnwhwx73qck5Uun/j/uy72h5Kk8rvfH/5+UMc8gqKoP29cvtE3RBIOgqkOYDWWBxxi86cbeiebjeGCp3k4xLilHD3efNyJOcZgUJRSco2FjjEYAsdgCNG6iO9bnlV+czjc5N6hsfbQV04LPR7SXrPqN59lLAErjM7VEUKUXfKj1iOthcxxju06VWs/xx2su/n894cAolyS3e1mupKI4PcEICJXzdKxXLCf6wZpPstvnz1yLgEAdJj9+wOKov7fyebTQQkemVft57iB2Rg20W/g3YsWQvrZSj0HrV621OeD40IPyItete9Z27NFg3VYRbQcOB7stTQIzMnJ2ZMAyDUwngtR9rHPUfnF7DtodFLPPqcoamFmQO4jtIEzN717s9TjgOQLVyjLqHzy8OETtV9e8/YjdfJZuIEDI4AYd1UCsDUUA3uCEPwFoS9ryutiUIxi9usvWk+0frY6Zc2Pbov9iF3Aoh9SjtK1PE6RAhsKNpUMlu94/hz+6mcbch5tE+qUaXg92H/l8suxxmNDYqPoAZx8Web6EvF0J+LUwHw4NuTyUbY21+NCTkRBFUVRbE2y6XAQAM7LZYEXnGn+btCRvG/evJm1bvn6Eg/LgJcW2nyw0BIBx0gZl8h8b/UEgT9nTZTB0rEc4E6WYbj57Z0b630xiIT5vL4ixSdzGya3UBcJjZ5Ibgt8qdMHT2cz+w0a1y/fkEZKEsB0nIZ7HzdfTwj2s9whN2LVFmZ/JoaDAFC8dFnkB8f2ncpk/n5fgTaMQ3Ut66KXJTwXTXcg9yqJTiLvjATQbYNR0piACiUhWOhy6StAzZdJJBJ9MdFKIqNWHL/2yvenLsjp5739tr29/d+Z89CEY3UnGuVz3Ai/wXwO8lwYRLulYMdqZr9BAeX9/Jiii1b6PHLMMh9MFgN9+Q3soCJ7y0PUyDHHYGLYCGCBHxzddXw58/c/BHzHIw3HpAnOaUfkc1zAVNuWjjxSQ+xKfYbpWA7wMKuIddB1X6tQsNDhgLU+OpCqrg/dJMQmwZogBfk3bm8zg7MqO192JKMDKnM+mnDqwBmx47eeYKmj5ho2EAMyxlnB+So816Bwsuk7Ox+zELBADZuKCELr2TFgMkwSd+P27QfTmP3VYSQRwL3bbfLi1DXHXZb4AnuClEgQHOKvz3hPEn2MMjcXuJNkEG2fDLu27q1DRVLLgZN+Cd6pP8pnuYCtLoatdfkXdF0b78eiOXhzXT5wJ9uBu2XAw71V+1diDAJzXuqwraFRy8sqiGQyUSEAQzEIpzpCpGPC0BEAij7FSWvOorWMaT8n5lwjEZhoccBpkQ+07G1BzVqf3JdHAgGgtW9VcllChDyJzAO/TjKWCpF3RQVrc8BahwfuZgGwOnVN/Yv2N2g7wDhEInbhWm3K3ebvbxtyUfCZA/3BGIhof/8evANNHCi6ocnX8Ssv3LQ7G/O28D8kw7e3vzIKs4sDk3FslTnSBOAAgYKwoSOAHy9c/irGLh5MxtioPpBw3iLgTBLDqpTVxzCTx0t42idN2MckANTW7d/amBFuH3NX8rkjmI/hEn2E2uMeHTL1hWA6lg1eVoGQFpD+3YHaZo32d7RLvKJeGVSX1O7yYYUSr17MVKaOqMj4aJTS44PFOD44zfeGrND8Iz9f/pmrSYGETHWcIhWWoomdOV4XAQSLIoaOAKpWbFwunCwHW331k8eFiZLGwuN7j7nMvr3hYxHA/uqmJcWJZY8d57qDpZYAWPrqNWvYWBNFYK7DA8nnzhDrktxxsvF0IkVRvYpYyEQq/37x4o8WGaHLdzp8o6CsxvFITiM6UKTbGhpKwHoSekaJwEyXA1YGYgjgREBZ5rr9APDXnqOT8fUTXNKIBpQ5X+UVELEsdugIIE6RcsVGT72og8oQdKRcm7v+u/4GbfzeBHDzp5sm+dGrdzoudv/VTIdNOPdeo31Qp2AoAm/r4LuVKzajMqnPnHp34JG+q2LX4hUhBQ+EX9iT51rrq19P5SmBLnFoK/FiB7RVr6rFGMG/oE6Doijxixcv5gWKo16bjFcNo0PGVDxdAakhWUNDAA9uPGAHccOfYyi2uiPMQlsAXlbBL8+fbe13sMLvRQD4Fe3evKfBXxhG7BHW2gJahu4l9p805HcmCCDRJf1x485mId71PWfQP1AU9WVT3aENgcKIm+IZTsTtjOQwVLOu2DDiGB1mUVua4pH5w7mW7ysoikrofNXp7W4V8JYksmD2MRAArmll3sahIYCKnApn1yU+9NE1kaF6xKgYHSEmZrjD7NcXDAcBWOkJwHWhP5w+eCYJN6ymcpd/kCS21e4LBTFX46JyugI8NOUY6t7wCjDV5oLD1x6QHZjXeqHlkv9AtXko6lEU9bcXL16My4talRzACydiG9pKkMFUJQTUKaBXMoaP81DDBxH28W/SA3JA+gUq41TFQEt9LnguDoSzB8+uZT5/QChKLKq0mUwnULRlEAD613GnymFTwdYSZr++YLgIYNnXCjhc13IwOyzvnP08N7DUFxHvY7VHbldTF5iibETE1eER24a7uR9sK6z94Wrr1c+Y8+kv7vx4x2F1fPkx18XewJrAByu8kjTMkcxBlw9LxtiQhmvPJBh6nlxwNw96dffqXQnzeQNCUVLJa7OxbBIbx1RuoC+aj2UY7KjaPyD783AQALm3J8vAcYkXWE6QgLWOKuG+WzAU63T5RHsm+syJyO1ICJo2AWV3Cy0OiWD2tg59Vpm7sbgvCq/egKdUc/1hSYRj1HHRTEeiX9DkuPqhhn0w4VWwKPa5Jgmi34iSJzzBQXtOiFaLomdNnDy98/nztwNKnDgsBIAqV0MpSQ1nQ+55/Jnq1YXRupZaXHD8yh1S/bKv15Q2ZAVKw64j8aBzCeo8aNm9e78uDaCBCCy1BSCYbg/RiuQXR/eeXIMRPsz59QfIQO+rblofaZ/YKfzMkcQjKJ/H3GiNjZiD+VCUXH59yKyBnmYBT3BTuhMAiXs3kgA6Kros8d39IcWFJgwPAWhu5B1wkcbwgTtFCv7CoNsb8jcGonMLjod/bi+r2x4lTwTeJBlRBTNPve5joe8jxhi4LvKHGJeEpgP1TeLBxum9efFmTnlm1RpXU79fMRuquTY626g+X11DXgEDVddmb/Jhjjtg2H/j9gTv1Z4EgEEVErA1toNgeWQDs09fMfwEgON2cdmG9D2OBBDrnAoFycXZqLVjjokhXy+fv11amlZR72bqS7xt0RhEgkjIRvQ0wGBwhpUOj1wLLou8oSiu+PitH27ZMsftLy4evTh9ZWzhNY+lAWCtJQRrPeW10PP53RtmSI+RpUD7o04Fc7wBQ/al8xOi0+7xMHqx8QRI8socsBPisBMA0cNjCDYfbPQl4GLiA3mJRU3Xr9384NiIA9ualqYHZv2gWOhLkkaz9CXAJkmfuksQXTp+QwlYaQvJuyQ5psPq+LK0l09f9kkjqgnohHK+qTUg0S3jR8HUZXTOROY7dmvoGcWZbAelyWXnKYqawBxvQJDOcXyimqWTfnnM2pEekDsiCQC/FlS2mIzlgKdFKMS7ZzQf3Hmw318mLuT3LeeKYxSJ7ZIZjsTBw1qtyNblAoe6/XFsEE51hmBx9P3a8lrUHA4q0RP231m5a5+naQCdyl5TphFUKWvzYdlcN1iVtWZoxEC7eS5PUA/e82HvT4BEz/QRRwC4CeiUIvzcHhLckzsP7z6ClrY+m1uZQAUO5u8rSila4cYKfMXB9LLEKso4dUgOIDyqpSR610yHT+IOcqMK2vZuOzCopFZ4NTVs3msd65D8Ehk9kuNYzXWAhjn8f9Esx9dbS7cN/ipwXOz1BN2/VKUAVAHbgY8gaAezT18xHASAm28zUYbWulsbCqpyAWBIK37cu32Pt2nFlhOKxT60axhjA94TA/IetJHHUo8Lsq9d3qQHLK/5/tTF2TgORVG6zLH7grs3HrCXBxe+wpA7mgiYz6YNWhheF++aDg8ePCBRTgOGPyf8CfGI6UEAGEtPhyNleOfepShqQAkchoMAkFlymu8Fhxta8Kv/nNlnKEBR1JKNJdsOsCfLiTipugndG4qlYmDpoSevHXjahsDmkm01r6kXYua4fcXTu23srIDc3/BL13QdoKjKMhBDuv/KbRRF2XZSnQNLLpXpt/Kl6TgMUe7+AJoA0Dyc7pYLmB6F2a8v0EgA33pDacr6AREA+gQqFnpBU/3hnMHK5pqA0UiFCWWpdjPde3yFyqhn4q37zi0M54XxCfh7qDvhgWy2G7hYeJ8tTi13G2jKu5+u/GQbLU96g3f+O2mnGwHgephqcSGAFQHnWi6k99dQ9w75McVHrPTQ1VqV0nCz3Bb7Q1XBjiHTBKKbk2KhD5RklnwwMkgtAegLQPGtLzTVHFaxBg4lVsWXLJd9riChZu8XnU4Fh565mq4GnCfyVKj2xayoUYqkS8d3n7TDLCjIZzx48KDPBqfq4hrusq/cO1k6qkwwaWiqH8eB1MDsBwO1ZP5TlCLeyW6OK5k00w8djxnM3LmpcPuA+AC1BKArAPu5rrCjfIfTh0q3aSYAn49DAIZi4E6SwrKv3N7VH/ggIWgLwcM0GMozKlvu3bub2F+lWsXKqp3SGa7k6mM+g1zTujxwWegNLbuPRzL79gnHDpxw9rQI+A1laZJDp/tLEOODAOLd0u/iscjs+yE016gSAB5l+AV5WQZCVd6mxt6ul5FGAHh6Oc33hB1r63fEuCVdlsxWgJUWne+IiIjMQA4MKpkoBdPxPGAbY7m6gM6C6AJef4igs7Pzbz424ZdY+qio6umyjqn2yJro8KE4qeymMtlFv4Cess6mHueJCzJT7CGJFXjgYxn86+WTra7Mvh9CU/UhNQRAN9RqcSfZQYAoAlYnlYdTFKWSPXukEQAaltAUfXL/afT7/3bL6u2JwaKoO8LpzrAUbf8GtAqd+a60IkkMSz+1BS+bEGg5eH4i83m9YW3mJjfply5daeZ6jo0NPYfCRLHQeqJ1YDGRFekbLmNSQ+bApBmKgD9ZDnEuqav6qwffUVa/XzTNEVhqKoLgQqFHDDKgdp+7YBr1G3Xr98Zg6hRl/1i3JI+RRgDO33jD0Yaj6RRFkZPr5cunWnlxq+PjFWnEwIROp3RuJNV3xmMcQ9ybdh8NZT6vNyCz68MLvGaljSKgGicXAzHxPt68Zls1s2+fcHL/6Qj3xf6kQANzcJQO8Ocepn6/Hmtq6nOxA/Sb21/T7Gk/3wsWf4q5+LuCK7t/IV1Jm3Bh8HjFsPFUn5zbJ5tOJ+IYAU4RIrvZrqS+H8YDYp+PTQAeiwOhfu1uN+bvt916wClNK29SLPb6lT3RjqwZ7Xb+vj+q3MWzlkGcb1y/i1QWxhXGOs3xAyvit9nzREW7DabIifNIvdbvKmd4HyF3GuOQdFNtIAJhfqQkEDI3ruAIlnR9RbV/8AjrfNuOIWPCzcXb93taBJGXpz1nVb8M8oyudC64cFjJI8wxsrQoYc1a4XRH4tSpTO44EgigYd1utcmt8A7+6dJPscle2Q3y+S4kGQYxqnVtGE0AThDhGvHB9WPi59YfF7mbBD9Fzy2m9ZCIhGM5ECVL+e3Z/XZnZt9egZw4RVFfr0lbHymZ4US+NubghJHRFoDb0iA4VH8kpC+26GfPnv0bMo54fF06fdU+zT/7pMM8d6LBoq2PyDShTN3zZdCVC7Nk8CZJSK0e8v+YhKorQneEE8C/4smHV+WezXuusKagX8J7hxUlAUR7RquNpfwQ4lzSrmNAizo+A0vXuC8MhM2F1S7Mfn1Ce3v7n/25wW3m2ugdhHnwez4E7x6zsTxIcsno6Ozs7LcGDolhc2G1XZR9XDse6xgsgVou60m0A2f35xEKR186ZZqZbkQykgmgO5rrD5/lT7MnSaeZJ8BACACJqmZN3TH0d1TVDmL8ohiEny2DBLeUgYmDiPUrN0TJ5jiR4kfqHCpt0Rxp5ACBspjt/WUIlcAMXQ3r964N5kX/yjOyJ1IG8zm9NSQADL480nB86KNju6E4sTR7MATQWNt0jj9l6AgAUZxWwXac76k2/xKKhOhcUpa6to3Zr89Ai1pWQN5TVF6ozcBFKnuIQfKZEyR4ZmBlj4GpH5FHeNQ5Mz0oZwtWB0eFijna9PFoU5MmrXvDCl/oFbOv+uCw5swrSS1Pl80cWQRwpvkcK4AbRiqjMteF+EWM50Kae9ZTZr9+4cyhCwrnRV4v0C7NmShTTwS6ApDOdIYEj7R1/VFqqMPF0xf98iKLL6CByAQdJkkqd9WNf9cM6WRUdt863cqPKyxsb28fUmsgWheri2sKXS38btE2kfcE+bEJoP1pu22CQl3EEM2nYa6kIGHUY2a/fqN2bf0uu69ciOMl5v5V2QTME6DPA/YUOcQpUnc9uv3IijlGf0BRlM/+6v2hIdKYB6LPnIlISPIKaSIEQxGxvgmnyCFYFtVZX7V7UP4ACOzf0nB8ZaJ7RqdshgJYxD6CxD9yCACtftl+ecRtnEkAGAGFanY3q4DBEwB6yRTEF19hG4vAVpd+AHMTrI3pqp4CY3sI5kW+aaxuChxI4qILFy78y4tfn5GoI+y/MmJ1oquJ7wN0kUJvZaVvQvdnE6MMSVAlJuKP22JfiLCLPbSzvKHfHkGIPdV7bBOd0g75m4aQTB+oeLKZJARrYzTxvn/uSCCA3OBVsGQMSwMB8MHZ1HvwBIB4+vSpVqxD7HmSuVJTwogubh21eV4WgZDknbG/saaROEQMBjdu3PhybXrlEdelPmCBwZRENFUlQpoYunz/9YXgsMAVckLzmq6dv/5BUzPi0tlrS3Mi8pqclrgDWw9Dw9FVW5XglG0kEECOf6HaEwDzJyIBuJj5DA0BIPZv2isjfmqowFGzIO8aWqWwKKK+GFxMvSE/rmDTYAMqECcPn3RJ9k09L5xpD2bj8ctUH95NNxEJr7KdIIFQYTTsqtxTT1Fv1JqcX7x4Mb+mvL4+QBBFMpyjMYVskoaNV7aPTQDt7Z22iS6ZankAJACcn5d10NAQAEaelGWs24I6ZlWn0Z6N3JWk1Al6EXEAK4RFyuN/PVJ3DAMqZjHH7itQs4ZGok352xzT/Za/FXxuDxbjaf4AT5+ehhH6GEQm0XQMG2SznCBIEv54fWHPuIDChOJAP07wY/HnzuS4J3p7Ne7g6trHJoCzp8/bBvIj1UsBxhiDyIcISdzQEAAGSCb7ZL3BEuq9cuWMhpuCrkpY+MhhnickeKU82b15t2QwIiMC+ZL1eRvXeNkEveAZ24GZFh6D6r9a2mOYLhO/bJ47pAZmXd+2vi4r1D7xumyOgmT10BwiRrt4qZO1PzYBFCSVmzkt8FZ7IuO6m4/jQHbQyg5mvwHhyvnzE50XeLVjrLu6fHU9gjJU/q8rskaXD2bjbMCVBFSUHH906xESQp89YtTh2sVr07NCVpaHiWPJRhKHVk38ARKCLo+ot0UzMDZQApZ4mqndeHoRcePxxHP40lOF7/iYBIDi9raSHTu5RnI1ybIxIgptKVwoTS+7zOw7IJxsPFnkutiHpIVj2qDJ5urzYemnLDAda9v1NdG6/R4TM+rKu4O+9gYiwFo+m4qqWwab3BEX48Kxix4ZgTkXpbMVJKADfQXxCugZ5IqbTSu1WJgAA7OMknm+nyP5u5GMTi+vJwb5PAVk+y8/vml5daPwM4cRpQhKD8j6mTYGqRIwRh/LP3eBaNckFUvlgFCWvnaVdBba8tELhfkl8ECxwBsKo0sh1jkJxF84EW0e+sqrmxw5JboCKvDPIGHkk7rK3Zg6TZ/53P4ALZNHdrVk+XAiWuSz3Egd3ndl3ZlzUNOIT4KhGEy12CD7whUCBTGtNeU7/DEj2Ia8zRl26MwyQgjgp/M/TVSYeD1ATShzP7ChG7mfZRgcamjxZvYdECIkMXlY2Yp2Fu35wMVjWJDhmwNo7v3lxS9zKlZUJvhyQ25xJ8pp2R3FRnUnAjYDKQmRxjy/OYEF984fvTSYhI9YB+AvmH7tyO6W9S6WgY8tyYapeW5Xo0vH0f+PxRy5RjLMuAUNVXsalPl68IRam70h1+4LlxFBAGh3qS6tXYMJIrH2IfOdiDl4HBdinJKev+18O6gAFQJk2PxYIeX8SfZgreaORzm0MKYYuh/lT+4+GV9TvPOEn1UI2WR0msQoFjSF9rAsIveuLOWixQOHBZ6QFpC94+eLdxYPRK2Mc6Wot0tWxhUk233jehfNxurqABPmrqtqt4U+D0y1OeC0wONtfnRR7c1rd1T0BhXp67KJO9sIIACs05Tqt/xXZKyZfofYkADQLzEnPG9o7n8AmLYqfs0bTBWviQDWpK7DE6DHi+BmXD57TZoTUnBI8bUPmI/BYk4aroUuTxaM4ecbysHXOozaVLR9x9u3r/pcEgXdxxqq9sb6s8MeCSc5go0uFoJmioddi4R8ywQBUTMvm+MBJQlrnzXWNVtokk4q0tctHykEcHR3S4n9127Ej0IdAeD1K5/rAnu3NxZqep9+Ae/WwrgSWPqpDVirqRKCBFCWtl6FAJRA239D1R5uRtCKTukXCrDE3D2E++4+Dk0UtkZY3FFESqcJpiyDeMck2LqyBuv4qYR2d8f5460xhRHF95zmeZGCFrRuQEDX3HmX3h3lYzqCBolZPNMZIh0S7+7dsh8DOufg/CmqY/KrV6oGpZFCAJiPMNkrowNT9WmSuNCk7mHhd+/xw8fmb6jOAUVx9QASQFFMMZh8ylQ50m3pGBsoiinRSABKYEjZrsr9xSHC2KeCaajNQ/mV6dSInDmt4UOvV7MxHHD40h2SPFMvndh/CpU4f+pyWyNRQE/uPpmfGbqy3v4bV5IDEK8ScsKQe131fjTV4ZLEUWHSGMhPKInsq+v0SCAAfOfKlZuruFNkaj2rybiGIlKDqTChpIbZf8CgKOqz4oQ1v5pqIoCxNpDqvfyDBKBE+5P2r1YllJb6WAUTUUs1FrHbS6G5WY8HLF0ByQq+Jm395fNnzs+lqDdeO8p2rvfnhZFgFTMdroo72fsxupJFTJCCm0kQFCeXNT9re4Ll2FW+dE0YCQRwtPG4Y4QwvqtEn+p64VqZjWNDkCAcbl27M3SVS9BPMIgdsU5gZK/+qxrPAV9OKFw9/3OfImAp6vVUDF26fumGZ1HMmosYGkZMvlgaRQ0hEDUvOjhoY4k6ITgu8GgLkUT+Iv3CgVQoJZKJGikD3dZwkdFuIP/KFZLcso+cbjwrVWb2/IX6pc9x/B+bAC6duzTDjxt6C/0ybI3Vn25Yat5mghDWZq49M5DAnV4RKUvIFU1zUhsziMeu/GsF7Nu4bzGz34eAd/vh+qOeUcsSrgimycAM8+FilSw1hKDUH6BaFyOViQys7vdI2DhduEr8uRPEu6Q+P7bv5LruKV37i4r0dZn2s90+CgE8e/RsZqp3ZhteiapaP7qRUw5rCVoFPH1y98nXQx4oW55ZVSSdpSBqUebxg5OSznCEhvW7B5w/CCtqNGzavSNcHvcbbzLyB122fzUvq3xh5s/Iz0mpOg5JE+PJCnqxsbAaU7sN2AClRHVxdaHsi9/fJezHyzdnZvrn3cW8jSRXoJp3pufCA7vZblCZuzUTpbaOjntDW2L+zKGzq92W+GnQtUtIGTd/cWgds19/gMwdJmwqS67cqljkCeiRTNK5dwWRMF9a2VDUwxRv6AptqSMCN3M/WLu86sfbV/pWx6A3oG5jx/rdMf68sFcoNirj7+hFHxwBYPideJYjhHYjAIwaVv69LK9sSrg8/g6aqFWlJroRsRzzEWgLoDhp7SOKovodY9An/HDph8nOS7068K5W9/UhE+ZtE/jL5RM/DlrswPoDV89dEmcGrfjJbZE/0WpZYVy+mueShTQUgCWmd53nCen+uVdbT18OwoRLzHH7iyN7W2Izglbetv/KE0xQ7GI89x0BVAyMAPAqk8x2Ai+u1zsFGtYdxNT2VYXVOYolXk9YupqPfWy2xmj1E4KHedDDsy1nB5cdpDfgEZ0akPUGmS7VE4A2Pog/c4CqguoqZt/+4gX1eCz65OFCnDn4fXKsa3Kb9AtnkmxBGWdH5oB6e8ygbSQCL07AndoKUpypV31BX4D1BuOcU7bL5mEVb0z5rt7xBBUxzvO9MarZkzkGE+oIAI1mkpmOUF+xi6i/UcXbXHuEFeEQt18y0wFsdFBrqrrp75qRGEzH2EKQTRQc3nUsivnMIQXGmJUtr6xFkUtd4CiqeS3H8SDBLbXz9evXg86r2x2o4VuTWpHpbu7TyZkkBevxAjD5qw1wJoohWBgJZdlrtww0oXN3tN1vW1ScXL7Zxcyb4ky0I1cKM9e/0uyNcX5L/moD4eI4uHzq8gctbge2Np/DMrbo5dydg8eo6DiHFNi3/UB+qGNUnfNCTxINpQz5Yko2ZK0xcaexDBZrWYPzPG84VHu0maKoBcxnDjm+P3LeLYgdRZgs5qRIqhQ9IUjnOMLW4u1VA9HjfwhnWs5oxXok5UdI455meq+AvJjCPXeu31k60LQrSmBo9/ayHTv8BbFvuVPkhPfAxFPqmFBUK6OTKEsHA2QDYGPRlq19KQlXW9Zwjm0sI1E879W36GksJPoJl6+9gG1Au6ORTOLM9e2x1vjlc8F9vj+eHjXoUzEUJ98HgUdymk/WQ5ox6zlJXBhkxNALJcAmjDrXeKrPSpb+Aqt2Y/Vu5s/7AhQFKaqTVABBreLGgmqP7IAc4E2VkRIuHH0JiX94z3TSmkmiZ8AaQ+N4wJ8mB39J8IW9W/ZiwOvEFy9+mcN8DhPFqeXn0NRMDDVdBIBrhienFVYC1+0qgqmG0Xu/8ajpk5A5BNpEwoEtTbj5/Yv+HSwq8zel2M1yIyFZqtU36AmiCLY8JL91wHlqhhmY9aup/qhPvHtGq91cdzAZa0MYMmWyaJrHoSuIoT0B/0SxFGPtEp3TXteU7sjpfsJdvXr1g/qF8GXxZ0i1FTUfjjIolj7uVY988ntovDIQAOYEWPaN+y87NjUE/e6bj3h646l2oCjiHtrOVQmAplJLfQ7IZntAole6L7P/xwRqNK+cueK0IrzwnGKRP4l5JL5+agxc7zZHVwgcAxl4WgRCcWZ55UC8m6lXr4z8ORG36PyLqs/ptXWJeZj8STBZDulBOU8P7NFcwOp3QWnWujTJdCewVsMMkoUzkoGVLg9k81x+K0wo6V98+jDh5sWbkwpiV22IlScTl3Ws+kmOYmNkyrp9lV3+CaRiiq4IpHOdXsV7JW893Hi83xHQSlxoueAfzI4m9RaYa6XauubStfHog4nzDRfGQ0H0qnyKemXAHP93B7pmxylS32J9G9UXeN9QZ4AFmEtT1zsyxxhuvKY6kE/4G8517YoNBd6cwBccI2lX7T0szUKXh+k+Xzq6CCt9YrkWV8gPK7q/p3r/gKKLuiPFOy1cPB39CTVr8kgjp4Md2E6wA/OxXCJtOS/0grSAnHMnmk8MTUWQoQBqq2rLd4mkc5zevjO/Ml+GNBFYY6qX2QrYVrwTa/oMyvmzP0AT9ummM/mxiqTn0pkKkkTRWoMKGX9Gkj6PZQM6fobKYu7UVTYkDyS0jQkcI841+SFdVVz12cqGdg3MkWCmxQbhlGUQZBuF9ZhPNNY1Og3GhjEsaKPaxmBc/8qoogbbibRtWq282vVVYXCI+4JAWJtRefbBgwcqdfGGGjXr6iySPNOvYowgbiqtRmXkI8KG/0b3aTzJDEWQ7JYNJWlrU/DUoChq9lCUYbl47GqU+9JAtXV/kSCwnCxqFIUzHCGEHwMJitQn9eUNDW1322TKAJYRi7t37/45UpFImJvuQZPMRixV2lxgTxKDPz/06u6q/aFdzpuzhoqTxVPp3q2H5iuiV+9zXupLjnG8OzV9dcjAWukIgW0gBk9zf6jIXH/43r175sxxB4sIh/gtPGOlM23POZhq0zGU1at33lmfuzns5uWbLFQFM8cY0bh25XpArGMimH1K363Ml3xPBFjgAAs5CMHha3fIDMq5cbD2cFxflCi9AY/HH85fsa1cuWV3IDcSMCMXJlVWK6F0ESNeW5ibaNl8N8jwy95/5tAZHnPcoUDrydYgxRIvyhSdUdRw/6hKXh6Ucxg/BmbfPxSO7j0W6sMOB9OxNrQPnpqFJ4vfRQgYIYQeOvbzPSHRLeX2ttJt9Tcv3sRCjX2quIE689u37wl2btqbsiZt3U3FUk/gTZKD+VgeqfRNJ3DuOQ+U8Wk/AgFI5jjCyvCC57UVdawhcZpUA3QpXx6SfxPvdlUjFgauYhInf2jaeTiF2fcPiZ1bdoV72YSC6RgWsDWUbWM2kgoGtYrGUgjlJUAgP+pWikdG49airY2txy83Nu04FBotT51elbPF8vujFxp3bdrXmBdV3BgsiDkRLUsFuzluYIYiHaa17S2BxEQRWOhwAEXXMHn8kz1b9hcO11H7iHqEmcH+nBtV5IsVQNXF7WEZGgyhj3NOfk29pqYwx/jDonF3S2SkXSJYY63cXjek+2JgcIiQlKRj6WCVTxnwpsrBbpYLyGe7AloBZbMUYD/HDYQzlgHHyA44+igmoYs5SiBK8Um1KZ1DSAFIC9+OsrS1Oa9fvx7WBUe9fOvp1gzn+d5PzDRw/tYT+CCZ7gzlOZXlzP5/eFw4ecXTyzLoHMdQChZ6XGKxowNBVBdCuUkkSKPrilBG46LzBcYbYnJF/BMTU2LqVdoUTMfw0SlbNIxrQIeme1oGQ1Fy6fnrl67/LgqUuz88sI22i39BfBzV8CE4f3RnCxXFtA+Fw8qIxNmzZ/+yMrTglMt8H7rmvQGmSdXMGwx1w0XGWP9k7+xfW7+77DrYfEF9xcN7D3k5/gVvcIPp3H2qxIk2FMF0ORZ7rmD2/7sBys8URUm2rKz2C5SEA3uSBCzGvY8RpM2gqhs3VA1jDUNF0dB2+4Edc27DhbMt59kZ3itfYW4+a+LUiu09L6R8X5MxtpDunQ3Ur7/ynlNPh9RvYsQA7fNK7vrZw2e8tZlV+/2sw8HWWAImY62J6zI6NNDKGdUNHGxDCcPfNhQqVlQG4Rww6riTejSwGjp9wKrkEpsgbtQbdNnuqe59f+qxJmGSbQ64LvCGg9sOOXd9JINWNP0hgMRw+/p9q7KMisZIu3gQTltGGEXUgFlgAoauVKeEYVLDNJHWZaQhi0kKJGm+Uoisr80H/jQ7SA/MOvPzTz/7DIXHEBP3b99ftCKqoEH6heNb9B5STdn6viHDKpjiDFtKai5+qDLK3zUe3H1sUpxVFp0RkN3qYub1m+tCX+AaywBj3Yivv46A1Ncx1+HSTZtHzLaotTMfz4elY9mAXjvcKXbkPtVEMOhoYaOH1cH5EMiPgJrSnYdedLzgDkXABPXmzZfbS3bWhcnigD1RRpJRqM9BQP8M6yCwDewg1TMbK3wSZ5RRYJKDWz+Z1lXu8s8IyC5eHb+mI0QU0eG42KPD7huXt/7WkeBjEQp+NuGA/3ZY6NkRxI/oKIxa3ZEWnLMyySN1s/xLF3KKaCICpXhoNpYNnClSiLCLg7zY1YcunricgZ48fU1P0+Vy9aeLJy7HF8QVb4pcFkd091ilFCUTTWIoKemCKXYNpODNCr7QeqL17/POHwqgKzi2mpqaT44fPD3n4Y1Hpddbb5Te//lh6dHmo3NrKms+6ejoIL+Dv48eOSsi8mvF052JIkidvK1sJLTMQAzmn3KIidXTLAACBKHtVXlb729ZXbuxYmWV/YnGE/Y/XfrJ/vYP9+xvXr1pf/rIafutq7faV+RsyNhUtP1+kCj8kadZIAgnOYDpp1xgYdUSTRvf1UiRrQkycFjofjU3Pnc8ViS9R90b2oidf2TgcZ4btaoWkziTSCINnj2kEb8+rDSC1wmdjAKZMv5ke3D+1gf8WWEQLoiHKEkiYABmgG04KBZ5ky8dbQsYl0g0jkTVLCWu3Ur3bmZjYeweEoiBDBwWubdmhWUNOkZhFBqAMXDrsjfUeZuEqC1xo6kpTwwMt0LjEKqkMcZA2fDfqMZVhmP1dsL0HFcM1sQ6KocgQeT5C6cvmPwuLtv/yEBxantJfaJ8nvsz1MChn19fN2yoG3pFy2Y6Qn5C6ZXr16/jsT/r2ctnOsw5j2IYcKz+5JKVYUUdopmOYKGNGUSFwDLGNCrqj+qhaER93VVIy1JPDEG8SMiJzkexc0R6RP/dA712NxdWF/qywp6JpjiAJfIGRGcwHCcCnY8YcyN6W4RAlFPSrqN7jw6sVt8ohhb3L92fvDK0MM/D3P+NcOoy4gxKsoTgxvViQdTclPmI6dQ1JuNtgWdoR/IjpgZkPjm690QKAHCZ8xjFR8ZPl38yLExcvSZGkfxG8Y0f2GLBiwmYSJELZnpcktEcRUTk6LtnFMM/OQYowwtJMQy0L6CiCkO10XE0kBcGyd7pO043n0GdAuHyR4/9EQy8GvZvPsitzNl82s825LSPdTB4mASAHSZ90MP6hBzSzLVQI4l/csBKSwBY6RTDzsN48RAoinyZG1N8uiSz3Od66/Wvmc8YxR8Id27eYTVWN7tGucS4bircemXDiq2P82JWPV4Rlv84L6Lw8ZrktY+rCra2xblnhBcmVrg++OG2K3pCM8cZxShGMYpRjGIUoxjFKP4w+P8R3TIy2n/fxQAAAABJRU5ErkJggg==',
      google: 'data:image/png;base64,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',
      sensenova: 'data:image/png;base64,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',
      ming: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAIAAAACACAYAAADDPmHLAAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAADsMAAA7DAcdvqGQAAEcOSURBVHhe7b0HlFXHle7/3ohON6cOgCRk2cq25SR75JFlW7ayQCLnjMg550ZAA00GgRBCKKAAKAckEyRypsk5ZzrfcM494ab6/VedBlvuGc+bN/83BJlvrW9dG0HVuXd/VWdX1a69/9f/uombuImbuImbuImbuEGxZs2aGkIIf1yIProQXx4qDe6ohDFCiIZCCF/1v38T3yOQn/8vuki2BMJnYrBg1Sk6jFvOxPePsmJ/kLJYqlII0VYKpPq/vYkbHOXl5U4zEV8QFuL8sr0hnh+2hjvqfUmdequ547nVPNTmW3rM3MOS9Zc4XKZXxoQoNEVqqRDiF6K42F69vZu4wSCE6HVKTyjjPzjJvc2+IqfeVmq+cIbajcqpWb+UWnVPUPPpIn7ceC2txxSxeHOYcyYIIZSkSA6o3t5N3CAQQvxGCPHh6kNlRuOX1pP77ApyXzhKTuMyshsEyWkQIqd+kJoNguQ+X0b206ep9eRO7nh6FfUGrOfDrSUcCSW26UKMFkL8PCHE45wms3o/N3EdAvCUpsS+j3dHeKjdV+Q+t4XajS+R1yREoHEF2Y1C+OtVkP18kJyGEQIvhMiuFyTv+TJqPnOGwJ+3c2e9v9Bm3HY+2RbkeKWZAIgLMcpIJB6r0ETt6n3exHUCIcSjRyPJM4Pf3M3t9T4j57md1G5WRm5jhZzGUbIbq1Wsr5BTXyW7QRTf81Gy66kE6qrkPBMh77kycp49TuDPm7nr2S9pPnQNi1ad4niFdkUI3S/3VUdRlOzqz3AT1wgxIebsKTZpM3ErgSe/Iu/5o+Q1LifQOEJ2Y4XsRjqBxmYVG2hVrK/jf14nUDeK/znFYuCZCDnPhcmrV0bNp45S+89buPvZr2k86BsWrz3DyVBynSFEezUePx2Jx39T/Tlu4ipDiPhDQojPVh2N8Iee35Dz9DpyG5wnu3EQT8Mg3kYRAk00Ao2Nv/E/FIBmMfBsmJxnI+Q+Fybn6RJqPXuBW58+St5jG/jhk5/QfdxqDl4yUJLJL6s/y01cA0SF2PHt6QS/bvsVOc9sJ6dxKb4mIXyNFHwNFbyNFLyNdXyNTbIbGRZ9DTX8DTR89XV8LxgE6hn46+oWA89FCDwbIfu5ELnPlpH7dDG1ny7ljmfO8MOntnHnH15lwad70IXYBaRXf56buEoQIlozLsTnC9ac5SetvyL7uSJyGpXibywNruJrqBJopOFrrONtFMPXMI6/Qcyir6GJv4GJr775DwQQtpj7XCW16pVw6zMXue3Jg9z652U81e1jik7HMESyW/VnuomrBCBPF2LFuxsq+FHTZWS/cJCcZkF8TaTRdYveRjqehhreRgbexjF8jWIEGpoWrwjBX9/E/4JOdj2d7Oe0Kj6rkm35AAq31Q1S+6lj+H+3mgeeX87I149xXIVQSswBalR/rpu4CoiLeK+UECteX3WBH9T/mpwGR8ltHiLQTMHfVMfXxLDobWz+HX2Nqoz/dwJooBOoHyXn+Sg5dRWLuc9FqPVcJXXqlXLrk7u544kvaDpkPR9uLI+XxMR2IUT76s90rSBFmCA2SQjxWyHEjyTBuLP63/teoEJoteMiOToixM6PisLc+sIyPM+fIKd5BH9zHX8zHV8zA2/TKvqaxKoojf8PBSAdwQi5L0jjhwk8F6ZWvQpur3uMOk9t4LGO65nz2TnKUnIBCLGY3qz6c10LCCFqCyHuUoX4RD7XET3B2vOVqe0l4VREiLiaNL9fu5iaVl4rKVIr5Zed8clecU+z5fgbnMbXTCHQPIq/ufFX+pqZFr1NYhal8f2NqrFBlQgCDTUCLwQJ1K2gVt0Qec9coObj27mv8Qr6vnKIXRdASwrNFIkFQogO5eHwL6s/2/805CgXQtxjCvOeSCIxKSXEGxVCVJ42EmJ5sUn+Nydo+c5OHp32LU/P+obZm09TCmgi8U71tm5YGCmtQBp/9leHubv5F+Q0PYmvpYKnWRRvi/+OAKpWAdn1NWrWj5D3fCl5T52g1p/XUXfgJt7bVE4YSAqxTwjxr9Wf52oiLpK95HdX5HEmsNuEaVsu0WTRHn5WuIWckTvx5x/C/9Ixckfu4r78rxm5/ADF1qZVfIkcPNXbvKEA/G9FiC0f7irhntaf4Wl8AF/rCO4WUTwtrghA/3cCuPIK8DeOEbAoN4Gq9gGsqb9BlLwGCjXrXqD2szv5eau1TPjoPDsuaaoqREoT8W7X0tELx+PDhRBrIsA+PcXiI2G6f3qEh6fvoFb+dlyjD+J+6RyuwkpshRHshSrOiRXkjD/MnSNX0Ovz3YQAQ4i95eXajSuCuBD5q06a/KTT12Q33k12q3I8zcO4W6h4W2h4W/zN+H8vgCpn0C+N3uQyLQFIPyBKzQYVZD99hJpPraBtwXY2nE4QFuKIKczFmmm+UP05riaEED8pF+LURWBO0QUavlXE/ROK8I06iGf8GXyF5bgKwzgnhrFNDJE1KUzWpAi2KREchUF8405y68hv6fbZdi5YIkjslcvm6v1c1wiakeeEEHXXnopUPjF0Pb7GO8lpXYavZQRvCwVPSzkDGBZ932GVEHS8TVSLgWZRfE2j+JvIswCdnMYaeQ3KyHmyiN90WM+Cb0s5HolH5DtebuwA/1L9Wa4GQL9dCPF8FNYeUJNM33yWuq9u40f5G8getZfA+Eu4J0ewT1WxTVbJmqyTOdUgY7JG1hSdrCkGmVNUMidr2CaF8I87zm1Dl/PiB9s5I18fInUkLsT7kVhifPW+rztExAV/TCTLz2rQpGATvhc2ktOmHH+bMN7WKt5WCt5WGt6WZhVbGBarBCBnBGn8CP5mCr5mKr4mCrnNVG5tGibvhZPcWm8DzUdvZ+X+oBoX4nUhxIPVn+FqQdfj/yaEWBIUovxoEubtD/Lc/J3cM2YrtcceIHfSWXyTQzgmKGRN0sgq1C1mFupkTJYCMC//mUFGoUbWpChZExRcBZVkjzlOraHL6PjBFo5ULWSIJBIbqj/DdQX5zo+J1Fzp8LSfsZnsBqsJtCm1Rry3jYq3rVolgtYavlYxi9UF4GsexdtUuSyEMNlNKqjd5AI59Xbw49bfMmbx2SuBH09V7/9/GrpeeZv8jGhmvyR8UCFEUH7X1/aW8vRrO7hj5AbyRu0lt+Ac3sIK7IUKmYUGmZMNy+jS0FeYOUm3mDVRI2tilKyJCrYJCvbxEZzjKvGPv0hu/gFuH/I5PT9aS6VcygpRUP2ZrivoIjpCKnXCJ4fIa7aS7LYl+NtpeNto+KTR2+h42xoWPa1jFt2tqmYCX0sDX0sNf7MogZYq/maV1G4ZJKfRSQJPr+LP/dby+U4FNSl26yI1H/Kv+nRvmsq9kURsoiGEogIfnY3S8t093Dl6A56huwiMPYNvQhn2iZXY5HQ+OU7WZJMMa4T/zehVhv8bbQUKjvFhHAWSQTwFxeSMPcOto49Su/8Kfj3qbaRPkRBiYvVnuq5gCrFu+ckI93VYTnaHs/g6aXjaRfG2M/C2i+FtZ/5DAUiHUK4KAs01sptHqN0mRE6To9RqsJIeL+9j/bGQKoToJETk7ur9Xg2cVNVcU4jlMrBgY0jQ+4vj/HT8enKGb8Ez6ijuCcXYC8rJGBexjJoxIUrmJI3MiTqZE3TrM2uCQdYE+aljn6Bhn6hhmyhHfRDHuFLcL53Hm3+CwMh91Bq2jbtHbOTfCtYwdtUBLsTiF2JC/KL6c103EEK03FUa4w9D1+BvuZvsFxU8HTS87XU87XXcku103G11PG10PK2lCAy8rapGfqClHPkGua2i5LUuJdBgN/e3/5aFG4OcNVkrhPix7Mcwwj+s3vf/NCJavJ8QYpOc7hfuK+GpOduoOXQDvpeO4S4oxllYQUZBiMwJETLGK6SPV8mYYJAxKUaGNeJNbJNNHIUGzkkKrglBPBPKcI0/i3v0Ubwj91Jr7G7uLdzNI/MO0Oj9Qwxfe4k3DqscSEKJEOeURKJR9ee6LnBOiKyEEHPkZke7mdvJbb6RvBeL8XVQ8MrR3968LAANdzsN1xUBtNGsT+kQ+lopBFoq5LRQuLXlJXIabOLxYev57FBUvusPR0ViTvV+/2+hCe2huIg/HInrD0dEFfV4/GEhhKSr+t+XCBnGHYmUVhgXInIJGLH8GPeOXUNg1G4CEy7gniSnezniQ2RI40+IkD5eIaNAI2OiSfok6ehFcU2J4JoUxD2+FM/ok/hH7afmyK3cN2Ezf35tL52+OMbEbRf54KzJ7gTW8q9YiF0hIdYJIZomSPy5+rNdNxBC3JYEZq04Rc1WK/C1PYO3o2YZXI5+SwAdDDwdLs8E7Qw8lgikM6jgb63gaxEmu3WIWi3PUqfJWtrP3Mk3J5RiVYh1wL3K/8XaXotrv5IHLIYQj0VE8iNdiK8UIb6JSidKbrMC8v0tqcsdQ2uZJQ6pQnwlqVz5TCa/Kk/GyuVRwrelBk3fLKLOiM0Exp/CMbEUR2EYR2EIR6FK5nhpfJV0yYKq/505QcE5qRLnuHN4xxym1ph9/HD8Hn4zaxetlh5m4tZyPr4YswwuxSVfLaYQIUOkZgqRuOoO7n8bphBzV583+Vmvb/C2OYy7QxhXOymAKB5r9H9HAB2qXgWetnL0y+VgGH/LCDVbh8hucpw7mq6m3/ydV3bBtv5Xd/PUeLxHSoi/hERqZTlYHvN5sNbQB4DVIcG7x0t46+gFFh46z4KDFywuPHCRhYeL+eBsmGXFOitKDDaGUta0ew7Yn4KZO0v47fTN5IzaSbYc9ZND1u6dbVIEu1zTT5LTfZSMgihZBSrOCWHc40pwjpEjfRf3j9/Ok3N30+vzoyw5nWBfHA6YSeWMEBvKhdgQFWJDOGmuFyLZXAjzmvg3/20kRbK1VG/jqdtxt9yDr3MET8eo9a53tY/g6mji6mDitgRQJQJ3exVPW+WyACLktA5Rs9kx7mq9hvGfnuSsmpR2axyJJcbJyyHV+7wCLSm6CiGWh1JiVWUKpOH3GfDukUoKNp1jwIrTdPrkGA3eP8zvXtvHz+fs5MeztnHv1PXcM2W1xbsmfcvdk1dz7+TVPFC4ml9NW8+jszfy7OtFtPzoFPXeO8EPJuzCm38UX2EFrilhnJMjOAvlel3FLj+ttXsU+/hKnPnncQ/dR82h63l41hb6rDjJoqNhdkSSnEsJKoXYmRSpdULEH63+fW4oALdEUuZcOT2O/eI4Oa3X4+5UiquThquTgau9jrODjrOjadHd4bszgYKnbQhv6zDZrUrIbrafBzp+y7y1JZQkhLzq9Z+udYUQv9aF+FDOEmcFrLgYZ9q6s/T/5Aht3jnEk68f4mdzD3HHjMPUnn6a2i8XU/u1INkLKvG+Vo7n1TLcr5TgfqUUz9xii96Xi/HPLiV75kW8k4/jm3AU9/hjZI49iX1iMa6pClmFKo4pGo4pURyW965ZI99WoOIYV4lj+DHqjNnOM6/vZPymM6wsUTmbAvPyJo6EaSr3Vf8+NyQi8egg+YU+PFDGPV1W4m59HHcXFbcUQHsVVwcdV0fjOwKQ07+Gp72Gr61i7Qpmtyoj0HAnv+yxjneKyikVYpsp4m+WhEv+w6AIIcRDMfigLJlitwaztlykywfHeP7Nwzy58ASPLTjDowtLeOiNIPe9EeG2BRHyFqhkL9RxL9SxLYiS9VqUzFc1Ml41LKbP0Sze8rJKjZcV0mZFyJodxTlbI31KiMxpCpnTNbKm6tZIt03SsckNncsCcMil3JgQ2eNOUnfJGWYfqmSbGrecuLi1c5csCqvqn9VE4k+GEH8SQtz4V9ZYs6ZGJBlfeT4OjaZswdO8CH/nMO4Xo7g6qn8TQIcqAUjjeztIfyCMt2MYb7swuW0rCDTexyN9N7J4j5y8LTSu3peEvCkkDX8plmJXEKavPc+Liw/ywsJjPPPmRf60qIzfvxvid+8qPPyuzoOLdH70lkHthSbZC038b8RxLTSxvWaSNT9G5nyTtFdN0uYZ1JijW7xltsYtszTSZmqkzzTJmGGQMU2KQCFtcpT0yRrphVHSJhlkTpDUsRcYuCYauEYHuWvqGXqtq2BlMGn5HSUpgSYgmkgsrv59bngocXOIAKasOkPtduvI7laBp3MUVwcpAPmpVROAVrUk7BjE26GCnI7l5DTew296r+HT/RWW5aPJlGoYxh1X+gDcWiq+NCnEmtIk7A3L/k7R+d1jNFt0gfqLyqn3fpinFod57H2NR96L8vA7Og+9Y/DjRQY/fDvGrW8lCLwZx/tmAuebcTIXxMh4rYpSADUsAVzmyzo1ZuukzdJJn2FUcVqMGlN00iYbpFuMkTYpQebEBJkT4mSOi+EYZ+Ieo+AdcYHaw3bz5IydTFx9li3lccuRTQqxNWwYT/z9L3gDIxIR/lAqUVpUafLIiPX4O53A083E01nD3VGzpv2/0bTo6aDi6RDE1zFE7otB/M328sseK1m8U4Y9QDKVKipXjT99tx9dmMPlfzudgDd2FNNz8QFav3WCFosraPxBlOeXGDzxvsaf3zf44/sJ/u39OP/6XpxfvRPngXdi/PCdBLXfSRJ4K4HnzTiON+NkvB4jfUGM9NfipL0ao8Y88zsCMEibbZI2yyBtphSASdq0GLdMMUifYpIxJU7GlAQZk1JkSRakyHgpTuYYnayREewjFLzDSsgZcJDb+m/i8cL1zNt4xgoEEUJoauJv3y+o67crihL47ve9YRBNxocbckNEOn4dNhPoXoG7SxRPlyjuF/UqB7BT7K90dzSsad/XMUhep3KyWx3k7g4reH3rOeQsEhOpbcWhqpEvj3L1uPJIUiT7l8dT8ZXHK8n/7Cjt3zhB2/fLaLk0QosPdRp/oPH8UpMnF8d47P0Yf1ic4JHFCR5eHOOX78b4yTtx7pICeDtpzQC+N2O43ohjWxgnfUGc9PkJ0ubFqfFKjLS5JrfM0UmbHSN9Vpy0WTFqzDJJnx4nbappUY7+jMIYGYVy9CctZo1PkTE2ScYYk6xRGraRGs6hlQSGlpA37Dw5vbZzV+/ldH5zG/sjJpoQO6/cQyiLRmuGw+EbM7FFRIh5O6Lw0yFr8HU9jbtLyHL+PF2k9y9p/nsBdFLIflEu945zR9tvmLFWukjy/Rhf8sEHH9xypW0Z/mSIVGUZ8Pa2CwxYepQX379Ip6VhOn4Ype2HOm2WqrRYGqXR0hhPLYnz2OLvCOD9GL+SAng3xt2L4tR5K0neG3ECb8TwLozjeD1G1msxMl9NkD4vTtp/RQBT/k8CiJE1ysQ+MoZjhIlzaBTHwApyhpaRO+AEed3W8ejYlby+9QznjOTOmBDTNU279e9/1RsEQgin3JMe9OU5sjvswN+jEk83FXcPw6Krs4H7RRPXizGcnXVcnatE4e1Sia/tKfJarGTEp4eICJHUEqklH8BfjS8RgnZ7g7HonLWXGPDRaXp+UUmXL0xe/NSg00caHT9Uabc4ROvFIZosjlJ3qcGTS+P8cWmS3y0W/PbdOA+9a/DzRTr3v2nwwzdj3PZmnNw3EwTeiON+3cQ23yRzfpwMKYJXktSYE+OWl+XUb1pTf9pMk/QZMYsZMkhjkknmxCuMkVmQsJg1TpA5NkXGmARZ+XFso+JkDothGxrDPtTAMUTFNTCMr18J/q57+FH3rxn5yUGkx2MIUfjd731DgAOk60K8tkuHXwzfgrfzKZw9I7i6RasE0NPA2VXH0UXD2VnD2UXD0SWC98VKAp1Okd1sLV1e22Ht0KVE6vUPPvib8eWVcFOIgRvORJj57TmGfXaJ/l8qdP9cp/PnMbp8blgi6PCxQdulUVovjdJsaZQGS6M8u0Tj8aUmjy2N8fv3DR5+J8ov31b56RsK9yxU+MEbUWq/oZD3RoTs1xV8C6K4XtOxzzOxzY2ROdskY5ZR5fVPlzTJnBaz+J8JQI7+9DEJ0vLjZIyKkTUiZgnALgUwxMQ+UMXeXyWrn4Z3QITs3qe5tdM3NJ+1mW/OBhUhncN4fMTf/8rXMfS4OURO20OWncXfcSfuHuU4eym4ekZxdFNxdI3i6Krg6KZYhnd2DuHuHCT7xRK8Lbbx9Lh1HIhYN7Sp1PVXrrQrjV+ZFOsPhWH2N8WMWVbGiK9VBi5T6fulRvcvDbp9GafL5wk6fBan/Sdx2n5o0HKJQtMlIeovruTpd0t5/K0LPPbGaX6/4DS/fe00D80/yYPzTvDAK8e565Vj3Dn3GLVnHyN75nE8M07inX0Jz+wynLMqcc6KYJ+pkTlDJ3OmSdY0yRjpU2W0ToysiTEyJuhkFBhkjI9jG58g66UkmflxMkfFyBwpBWCSOdTAPiSObZCJfYCBvW8UZz8dZ18dd68oud0vUrPdRp4as5qNlzQ5E0SN7ziH1zUSIjX7cAx+mV+Eu/NZXD3Dl6ng7BHF2V3H2U3F2U3B1V3B1bUcf48yfG0O8dOea1h2olJGs5Sb5t+ONKXxK5Ji/daLMOOrC0xdqTF2ucKQrxQGL1MZ9JVOv69Men1h0uMzna6faXT5LEKnD0pp/+4p2i06wIuL99Hjo/30/eQAg746xNDlxxiy6iRDVp9m8NrTDFx7it7fnKDL8uO0+PwwdZfs4Y9vF/HL+Tv44Ywd1Jq8G9/E/TgmHMMz9SLuaeU4p8rYPRmnp1tHuFkTTTIKdNLH62SMi2Efl8BuTfsxskaaVcYfbpAxRMM2KEbWQCkAE0dfE2cf3aK7p4avh0LN7pe4tfUmHun/KSuOB1GE0EOx2I5L13OuAiAQFOL8lDXF+Ltuw9urEmfvEM5eYZxSAD01nD2MKiF0i+DqHsLfqxJvlxPUbL+aCV+ftE66lFhyq2zPMEJ3CCGyy2NifdEleHl5GdNWKYxfqZK/UmX4coPhyzSGfW0w8CuD3p+F6bn0En2XnmHI5ycZv/I0C3eU8PmxSraUm5yk6jRNOo/yvF5SvmquUP65XHDKiJrT8iYOsCYqWHg8yOitF2n35TEeXbibOyduJnf0dvyjD+IdfwF3oYJNBm9OMkkfr5ExTiNzbAzb2AT20TFsI3SyhutkDTXIGqqTMVgja1AM218FYODsrVt099RxdzfwdgtTs0sxea038Nu+n/PFoRJrVgzHzTdMM3K3EKKFiIcfqm6Da4q4SPaTfvuzhVvxdN6Pp1cEZx8VR58o9l46jp6X2V3OAGFc3YN4uhYTaL2JFi9v4IghD1whlEjMl+0ROu25GIl/eKASXll+ibnfqMxYpTPpG52xK3QKVsYZt8Jg2LIKBn92kZeWnWH2+vN8dDjEXqPKoHJ9LY92FSFOKEIsUURqSUSkligiYTEiEktClxlMxZeEUnHrMyjiS0IitSQkxDF5PCzFIh2znUl4/1KC4duK+dNrRdQZs8U6s/eNL7bCtLLGKtjGaNjG6NjyY9hH6dhH6tiGa9iG6NiGyOlffsZxDIrh6G/i6GPg7FVFy0/qpuHuHMEr90M6FZPXbD0Pd/uQz/aXWktiNWksS6WMMfF4+I3qNrhmADJ1Ib5eckTlBz3XE+hRjKdvBFc/A1ffGM5esb8KQPoD7h4q7q6VuNoe4Bf9vmXVubC1IxYXIqbCH2Sb4ViyxY6zeuyttRW8tlph7hqNmd+azPgmxrSVGtNWRpj89XnmrDnHsiNhtl9SOGOmCEoRieSylBDvR5PmIBl//99NFAl45b/XhegvhHg/JMSKEiHWnxTiyFFgwdEoDRbt5UdjNuMbvg9X/kXsYxQc+VEc+ca/E4B9iIFzsI5zUBzHwH8sAE+nCH55Wto+RG57mf5mM4/0WcaKk0FLBMGY/oEeD14/J4VCiFrnEiLZfsFe/F124esXwt1PCkDD2cfE0VvD3lPB0VvF3VvF2zNMoNsFctttZPSnRy3jW1NcIv663AhRY+KnJ8oSfLy9kgXrQizYoPLaRsMSwZw1KnNXlfD2hgusO6lwzkxSlkpNFkI8cIXVn+//JeB//W/plwghBseEOCVnmo9Px2j01j7qjCjCNeQEvlERXKMNHMM0nJJyuTdIwzXYwN4/ir2/gaNfDIccHL1juHtIJnB3jeN50cTTycDXycTXwcDfTqFW63Jy6q+n7qhv2BOOWyIIJYw/Vn+2a4a4EEN2KyL166Fb8HU/jatfBEc/FUc/HXtfHZv1GlBw9o3i7qMQ6FVGoOMB/pC/gcMmRIXYmxCJpyoSxhNy1J0oNdet2B9l0cYIb2+O8vpGjQUbdV5fX8mijZfYeEa3InXCKTFTCHF/9ee5WpCZR4WIDxFCfHEsCVM2XuQ3hdsI9NuFf0gxnuEK7mHS8FGcA1Uc/VXsfRXs0unrbVaxl4mru+TfBFC1M2rgb68TaBUlu0WUWi1LqPncl/R4ZTOlKTCScTWSiD5d/ZmuOqTzFxKieN7mCm7tuhF/v3Ic/aPY+muW0m19dbL6aGT1U7H3U3H3CVqjv07ndUxdf16mYSmXR6BX2rtYEV1yuAwWbw6yaLPGO1s03twUZf76cr7YH+JgSZQSPbksDm8JEbluUr8aIjVNhpF9eiFKi7f2clu/DXj7ncQ3TMExSCWrv4K9X9UsKB1hVw8dl+UUmzi7xXB1jePunMAjd0ZlPEQ7HV+by0GwMgS+qUreC4f5YcNPeX3NKWSMhZY0elZ/jqsOU4g+cgpvMnsnOV334OkfxtlPCkDH1t8gq59OZt8omf0VbP0UfL0qcbc9wNMTt3A8AZFUYveVtoJ6rOWhS0rs0+2lLN1msGR7nMVbFJZsLWd/JVyIJqQ/ZvkI1xsIh71KLCkXG5wQkL/qJA8MXouz2x68A8tw9ZX7IarlA7mkD9Q9iqubjrOriatLDE9nuSUex9POxNPWxNNSx9dCs8LfA00U/I1UajaqJK/edh7t8hl7K+OpuBCDqj/HVYUQ57KCIvWXjaE4vxi+jUCfc/gGy5GvYhvwHQH006wR4OgXxdujhLwXNzFns1yUQdhQ35JtAY5TpdqpraejfLgzyPvbwywtirB8f4R9l1R5ZPq5kaRz9We4niAPb8y4OTAuUjJUkE9PqDwyfgO+FzcT6FmCt4eCS47+XtLwqrUT6ry8Ne7taFr3IawweHn/Qd5+srKhaPgbKdZl1+wGKrUaFVP7meUMmLuVoBChhEhcO18Agu5LKREbv+Yct/XZhW9gOZ5BKvZBcrPDJGtgjMwBJllyx2tgFM8AFV/nUzw+cTe7K/RyIcT68oh5j2zrVJna53CZYMWBCF/sj/LZ7ko2njE4WmEWJ67TUf+PUKlWSmf0VVWIU5uKo+KF6evxtdtAjhRB97B1MuqWR+Mv6rhflO97E187nYC8/3DZ+DIbil+mvmskDR8lu36Y3BeC1JTZTV44zkMt/sIXW8+lZOhb9f6vGhLw5wspYbRauBd/jwP4h0RwDFSwDYxaApA7XlcoBeDqX0lul91MW1si1+ZbdF3cJs+8I6Z514nKmFh7NMLKAxG+2hdi56U4F7VUcVSIn1fv90aBEGFfTIh1R6NJmr68nUC7TeR0vYivSxSvNHwnHV8neQ2u6kpcdisDfwuTbMkmOtmNNHIb6eS8oJD3fJia9YLUfqGS2+sX84Mn1zL8lV3ibDA6tHq/Vw0xIWYcFvCvY7fh7nUCz1AF1xANxxBpfEndon2wgWughqv3RR4csY2dioxtT+2V+weGYdxZrCbXHiyJs/pQhJX7Q+wpTXBJT6nR2I1r/CsI6ern8nWwLRSj3rQt+NpsJbtjGd52Cu62inUZ1i8vw7ZSrJtPvqaaZfxAA9UyfE2Z8tZKbhWkVr0gtZ4t5c76xdR5Yj1dxm9k79nI7Op9XjUYQoz/7FKSOwdvwzOgGOfQMI6hOo4hctRfEYB8Hei4BoZwdT9Ax/eOIxMjXJnWozHxi/I4bDoWZN3hMHsuJrmoJYsrjXjX6v3diIgmzKelAOQKYW2JyZ9e2oSv+W5yWpfia1WJr41iCcDTKoK3aQR/4yi++oo17efVj5JbN0TN50LUfLqU2jKX4VNHqfPUJn7W6Cs+3hShLCamVO/zqqFMiMJpRSq+njvwDA3iGK5iGyZHfAy7FMBgA9tg3VoGuQdUULPfLhYdNuX0v0j+e7mELNOSG46UxdhyIsLu8zHOh5PhslD0hh/5VyDjGSLxeF8jEQ/LDZylR0P8tM8Gcpodpla7CrLbhAm0jlg3nbObqvgahPHWD1mZzfLqK+RJ4z9xhtse38UPnt7I79pvZMSCkxRdgEuq2CZvXFXv86pAGu9kLHGp04fncPc6hHukgmOEjn2Yjm2wiX2wiU2eeQ+J4h4SxtXnIr96aRd7NCGXLwtlG4op7g/GYd8Fjd2nFeQvVK4m/tN4/xsVISPWIZ5MnpOhcjM3XKROq7XkNjtBTosSsptXkiMzocmcx43CBBqGq5y+5yuo0+Asv263ndb525m89HRky9FQ8pIp9gghpkgbVO/nqkAmeIiLZL4Mbf7j7IN4Bp7HPVLHMVzDLk++hhnWubc8/bJLv2BoCGfPo3RefJIzieThK+2UVBpdLlbGOXw+SpmZotJIzfz7nr5fqFRjD8RTiXMXk9DjjQME6m2kprzk2qySnCYRcpqqVubzQKMIOY1UsuuW8ECb3cz5tozSRAolmdoqU+pcs1F/BXIv3BDJC+uCKX4ycQ/eocU4RxjY5MHHZWYO18gaHsU1PIpnSCW5fbcxb3clFULsvdzGv5SUaytCKqgxCOtmUfV+vo+o1M0V0ifYGTR5Yshmsl/Yza0tK6nZJEhuU4Wcppr1Ggg0UqjVUHr8mxj74VFkJjEtkaDsTNm1TwQljacJMe2LMrhj5C78I4M4Rv9NAI7RJrZRBrYRKu4RKr7BZfxk2Ga+LU3Iff99sg1FUe4PRkwjpCSJGqmzYS1+1RM0XgsEY7Gt8jUgj5ff217MD5r8hdznj1XlNmpWVfDC3zCCv0GYWxsr5NXdx6O9VrGjNE4onkzquqhTvc1rAlWIgkUnBTUH78I7MmSdftlHVAnALgUwskoAzhEKvv7HeWbmDg4lQBXJg/LfB4OxB1U1QTwFFYpWv3r731dUJhIT5XXzC6bGhZRgwOv7yHlmLbc3C5HXTLUyoUsRyFdBbpMItze9yO0NvmTGX45TbqaSsf/h087/EuT6vSSRvDRxaxk5Q3bjGxHEOVKznEBrFpCzgYyEGSF9gjD+fnvp/tFhK71pJJXYIdsoLQ3/0NoKVvQ98hJp9T6+r5AVSOT3vmTGuJhKsKXY5LH+G/A9t4e85kGym8rCFyrZTRQCTULUbFpKzYabeGLo15w0kiIuxMjqbV51RBOJp0PJVHzgyrNkD96Hb2QIx0gN+wgNm+Tl10GWNQNUUmtoEZM3n7HOscPxqhMsLWKMS8aT35aHtX+Kqf8KgLRIIlEQSaUSRyoMLsRh/EeHCdT9huymxeQ0lYZXLfobB8lpWk7NFieo0/wzFu8qEzEhOlVv86pDFYlC+R7r/MlJ/IPlEjCEY5Qc/arFzNEyJErDMSaKe2Qx94zZzCdnIjLgs0xVY9YUZihat/IL5dY5wD8jSlRj2zlFcKhMZ915jd/0XYuv4VHyWoSstHc+uSJoqpDXvJLcliXkNFrDsCXHOWekrn2CaI3UGHkE3PK9I3iHHMY5OoQtX079cvRrZOUb2EZHsY+J4Bxyit9N3cFOA3nZ40D1tv5ZURE2vi7Voeicwm4lZd1wymmynUCLMrzNIvjkiqCFau0RZLcI4m+4l9/2Wy6PgfWESDxTvb2rCg3GyFCoBm8dxjfsCN5xIRzjNGwvRbG9ZGB7Sceer+B4KYxnyHEazN9rXYdWRWp79bb+WRFWY43l0m7rOYXt4QRvH1S5q+Mm/E1P428VtpJhZbdSCbSUO4VhAi3O8IN2y5n/7UlhFbm8ln7TXwXw9mG8w4/gKghhH69hG/s3AdikAMaE8Q85RNt39llxf1ERu/bvr+sEmhC1z0djJ3dXmKwrMfjyAjw+bh/ZTQ+T3Sr0dwLwtwpZaXQDDb+l74JdlMRSR4Wo+A8zll0VqJcF0HDRIbwjDuOcEMQmEx6OU8gce1kIo8NWUgTf4H30+uSQlQlDF8nW1dv6Z4UmRK2LWvzYzooYy8+pLLsk6PruefJa7iPQSp4RyLR4Kv42inVg5GtTga9BEfXHb+NSUhxJCHHtls5RIYbIfB2N3jmIb+RhK6GhFIBMfpgxXsc+TsOZH8EzqpzcYbsZvuqkdAATprhOkxheAwghsorjFO1RU3xxNsInF2IUrFe4s8tuAq2KyW4bxd9OHhVH8LWJ4G0jfYGT/KrnWg4qVj6B2UVFRWnV270qUFLJb84LaPzuIXyjDuMuqMRmJTLWrDSn9gIN59go7lEl3DayiJm7SuUWsAyl/y+lc/tnQWlCbD0ch0/PhFly1mDe4TgP5x/G1/IcuR01KyTc1y6Mv10Yb9tK8tpf5O6O63hr6wXdFGKjvD1Vvc2rgnAqHj+egsbvHcE3+hDugoqqNGgylXmhYWXHkomRXPnF3Jm/g0VHQ4RE6lD1dv7ZEUqmlh+LwyenQrx/Os7Ck4IX5pwhu81xfB3C+NpH8XZQ8HVS8HUIkdvhEnmtVjN15XErLF4I/docCkVS8TOn/lMB6Dgn6njyL3F/wU4+PW/KJeBfTwFvogoRIepJAXx8Msg7J0xeP5Gi/ZISctvuxduxwkqifUUAno4hAp0u4W+9jv7v7aM0KeRWzLU5DjZEaqK8UCkF4Bp9BPcEKYAwmYWy0oWOfZKOa5KJe2wJD0zcw5eXEjcF8B8gLMRTZxPw4fEgbxyP8foJQa8vK6jdeT++ruV4O0fxdlTxyKxpHUP4upThb7+N1q9soSIp5LlAx+ptXhWYQvSTIU7tPjmNa/ThfygA10ul3Fewiy8vxm8K4D9AVIhnLglYeqSC+QejzD+aYMi3YX7QZz/+7mX4umgEXtTwdYoQ6BSxMq35OxZRb/K3nDdiyeS12haWly2LE8mzw9dV4H7pMI4JFVY++6zJGvYpBo5CDVdhFOfYYu4u2MXH5xOEbgrg3yEhxDNyJl18tJJZ+6PMOZxk5KYoPxq8G2+PYnw9THxdNXzdVHxdI/i6leHrvJdHRy/jVCIlN4TGVW/zqiEixLgFx5P4xh3EXiirWulkTTawTzFxyNTnhRHcBWXcWbCHN48blN3cBv53kAKQu4HvHalgyj6VqQfjjNpmct+ovbi6X8TbK4anh46np4qnZwRP9zL8XQ/y0MAPOWoIWRnk2kVQCSFGfVIMueP2WSnR5eiXVa5s1gyg4poUwTehktvH7WXS1kvyDmBIE/FrWqDxeoN5WQDvHCyjcHeICXs1RhcleHDcYVzdL+DpZeKW18Z7R/H1Uq2EGr6uB/h5v6UcNS0BTK/e5lWBjAeQZd2XlySoM2E39oIKbFN0Mi1q2GSBw8II3kkhcvJ30+fLw9ZOoCGS1+addZ1CCkC+At46WMaEoggv7TIZtj3BgxMO4+x5HncfHZdMHdPHxN8nir+PFMAhft7/I47ErNpA10wANlMkV29Vk/x05m5cEy5imxK1jG8JYGoU+2QFR2El2eMP0nrpXisNy82dwL+HFIDcUl+wr4yXtkcYtTPG4G1JfjrpCM4+F3H1M3H2N3H1j+Hrq1oCyO5xlF8M+Jgj5rUVwP82RGqWTAnz+Bt78U44ha0wSNY0laypGrZpGrbpUZzTwuRMPM4Lb+/lVFU00NLqbf0zQwjxR/kbztpZwshtKkOKkvTZmuKBSSdw9C/DMcDAOVDHOUDD1S+Mp18lvl4n+MWAz6/tK0AiLsS/XUimRLvPD+Mr2I9tSgWZU6NWynTHDAP7jCiOGVF8hed49JUituhW6paT1dv5Z0YklZp/JAETtpxn4KYI/bYl6bI+yV0FJ7EPLMMxRMc5xMAxWMcls670r8Df5xS/Hvo1x67lK+AKyuCDmYcUciYW4ZlegW26hn26jn2mTtbMKPZZOr5ppTwwtYjPy2Td3tTNlcB3EBapXTvUJKM2nKf3pjA9tsRp9Y3J7eNOYRtcgWO4iXO4iX2ojmtABE//MgK9T/Jo/ipOJKwCkddWAJpIjV8dhXtn7sQ7+RzOmSpZszVssw2yZuvYZmv4Z4W4bdJ+pu4rl3cCbwrgO6gUYv035TEGrr1I901ROm9K0OArndz802QNq7CirJ0jYtZtK5e8YTWoDH+vYzw7daOVzs649gKI9zuSSqV+t3A3ngmHcc8KkTlLx/ayif1lA9vLGt45CrmTT9B5xSkOmXHrUshNWH5UenFS7Fl8MkLPNcV02GDQdn2Spz/T8Y0+Q8bIyqrs4lIAw6sSTrmHVuLtdYhmrxZZTrV+rQUgEzmejQuj41cnCUzai29WGfZZUWxzDexzDWxzTdxzoninneW3rxaxXUvKCt6/qd7OPyM0kVggHcCxm0/TaXUFLVfrNFkb5+H3I9jzz5A5RrGCa2WWUfsImWlcxzOiEl/vvXR/f69VY+iaC0Bm9KoU4sQbJ6P8YEYRnhlnsM9Vsc3V/yoAx1wV95xL1J60nY8vxWUuwCHV2/lnhCLE5p0x6LHqKK2+CdJ4hUn91Ul+vKCCjFHnSRsbIS1fJX10lCwZcj9S3rIqw9d3JyO/Om6l11FE6toKQCIixISDAh5esBPvtCO450ewzdWwz9WwzY3imKfinFuBb+ohui0/wfmUOK2K2E+qt/PPBCHEfWEhKhYeLqPlVydo8o1GvZUxHl+WpM6sctJHl5E2TiFjrE7GS6YVce0YreAdXUHewCJmbbZSEF0fAlASsekyOKHTV0eoOaWIwLwQWXOjZM6NkvFKlMxXojjmq7hnnednL29lU9R68H9qZzAixOuyYGXv5Qeov+wc9VYZPLEqyUMf6HgnlZA+NkyNgiiZBQaZBbLukIHzJQXvqAvcNWobiw9XFdBSReKvGdWvGXRZYzeVMt46q3DvzE34Zl8ia75O5jyNrFdNMubpZLyq4p4bJK+wiKHfnpClURQRj19fyY7/h6GqxQ9AUZrcRJMlaL8s1Wn66X6e/aqCx782eGyl4P73ZKm5UtInqtSYqFs1hTMlC3Sc4yP4R5/i14Vb2aknZNa0L5VrmCTzryCIO5hKKkUJePad7TgnH8Q2X6kyvqy596pO2qsRbHOC5M08y+/m7qBIsxyYT6q39X2FiEUfTKXMeFQPfhwWYtFZWU9pw3Ge/ewMf1qm8cgXMR5eJrhjoULm5HLSpmjUmGySVmiSMVnWItRxFoQJjDpEvfnbrazmhriGqWG+C1UVueUxQ5Xr0olFxdScVoRtbjnp8wxumW9SY77OLfMV0ueqBF4JU2fSPoavOyOPh89/Lwok/hegqmpOIq4c101llTz9W3qukoaf7OOxL0P825cxHvoizo8/iuOfU0761BBp001qyHJ0U6sKUmRONnBPChIYuoPOS3cjY8F0kXq1ej/XBOFw2FsZMxMy2fvaUILH3tqLc8pJbK8q1Jinc8srBre8opEx18AxN0z2jJP8bOo6VhTrMt3pW0HDmFq9ze8jNKW0YShlLj0khOi58jC/f/84j3ym8bPPDH72eZI6i6LYp1eQOVMlbWbMYg35Od2wzlc8k0r4Yf5W5uy6ZCWLUBPXSe5ExYwOMZOJcxGRWn0+JVJjtl4ib/JOnHPKLUcwfY7Ov0gRzNXJnKPinV1JTsEeGr29G1kGQUsl91dv8/uGILiTQjQph/DCE0EefXsXv/6gjJ9/bHD/xzHu+SCBb16IjKlBMqziVPHLAjBJm6GSNV3F9dJJHp21g63RFMFU8nQwGHRX7+eaIBqL/lzX9dtEcbG9PBlPbjFS/Omtfbgmn8QxWyF9jsG/WFW3DNJnR8mcGcU7uYTb8jczeXuxDBU7EhWx701WsP8Ikbhm5QTYqkH9D/bzs0VneGCpwj0fGNz9cZLai2QdojJumREm7WWDGrPiVnm6DCmA6Sq2GWH8Yw/Q/oP9Vj0ERSRmVO/jmkMIkRFOxj/ShBCT95RTe8pOHNMvkDVHIX22Sfos+SV1MmcYuKZHyB5/ggcL1vFNqYkpxNlScFRv8/sAueVrpGIfXxTQd9Vxfvr6ER54P8QP349SZ0mMW5fE8b6mkDYjyC2zVNJeNv9OAFmz5LF6MXeM28ysoqpCmsF4fEH1fq4LmKZ5l5lKHTichLrvHcA9cT/OmRVkTletkZ81I0aWLLk2PYpnSiV5o/fy3CubOBZPyeqg35Zr4e9VsghpfD0Z+1QabfbeEn42fzc/fLuMOu9GuXVxjNzFSXyL4mTOiVBjpsotsw3SX06QPlsKIEb6TA37ywruwhM8Mnsjq8tV+TuJkGkOrN7XdYNIKlUoc9m/eybKj2fuwFVwDOe0CrKmK1a9Pds0k0wZMzBFI2dyCdnD1tH2va1W0iRNJM58X2YCGTanxmOfyqn/47MRfv/adurMP86tbwfJe1cn8F4C73tJbK+bpL0sjS+rk8fImB0nQxannqWTMTuKY1oZ2WOL6PXFPk4KWeAqiSa02tX7u66gpBJTpEEHrztP7Qnb8RWexzE9bEUJybjBrKkyejiKbWIFvoJz1B7yLb0/3WmJIC7EN6WU3pAikNnTTCXUQKRiG3UjdEAe2Cwr0Xjund3cMfswNV8PEnjLILAojvudOM434mTO1bllZtQqR5suy9FO06kxRSF9ukbmbA33lAv8uHATS4+XW3GVoXj8vCrUnOp9X1eQN18rE/Ezu03Bc4t24x+7h8DkYuyFly+PFGrWPYKMCSHsBSGyx5/i9qF/YdBnO607b6aIf1NaeuOJQFWLc8xo+SBIWKd1XxVr1Ht3L7dNPUT2qxW4Xo/ifjOG880kzjcEWa9I30izStGmTZelaA1qTNOoMU0lfaqKfUaI3AkHafnudk7FBUoiWawK8ePq/V6X0DTt15Wk+PhilF/P3kJg1H78E0uxTw5aUcMZk+Ret4JtvIqjoAL/mCPUHvQ1g788aCVWjgtx7cuh/F9CiGK7kYz3KEfw8VmdJ94+SN60AwTmBnHO18l43SRjoUnW6wkyX02RLpd8sgy9LEY9XYpAJ22GQfpMHds0FXfhee6fuJ4398ltNqgwtX7V+7xuIatrlcT0j2XdvZk7L3L3Sxvw5x/CO6EM++QImRMjZI2PWEklMsZW4nyplOyRx6nTfxV9PtjBaSMuS/59EBfihrlLoCf02dJQC48r/Oa1PXgnHsM9J2jVIbZJASyQAkiROT9pTflpMySrRn/aNJMaUzXSpkfJkOv+aSre/AM0fXsrR8wkoaS5Uh6/V+/zukbEjC+QP4jc+x67/ix3DF+HP/8EngkV2McHsY0NkZ4fJHNMEFt+EE9+iLxRp8nr9Rfazt/M0arQ55S4jo+PyzXtV0KIRqFU6p0zMRGduu0SP56+B9fk03hmKtjnaGReNn76giQZ8wVpc6ThDWvL1+K0KgGkSQFMU8mYFsY96SL3Fmxh0ZFyq3AlRPOq933dQ0kknjcTol5JPCbX+QxecZJaIzbiG3MW19hKskYHsY8JYZPMj2AfreAZGSJ31Hly+qzhiYnf8vGhcqvypyFi1+4a1D+AYSSejKXi8nXPviT0+vI4dcZtw1N4Bvv0oBUYmzVXJ2O+NH6C9PlJasyMc8tUgxpT5YivYppF47IAFCu20jf2IM3e3Wlt/Kip+NdCHMuo3v8Ng4hp3q2K5ClZJqr/VyfIG7QZ38hzuEdV4hgdxDEmhH10BPvIEM4RIZxDK8kbcZ5b+2znvv5fMmHVKQ6GjbgqxIdJIZpK6kJ/uHo/VxOKGc0XQhjyZO6N/eU8NW8LuaM24Z10AddUuewNY5NLOenovZogY17C8vJrTDGqODl2mfLPpOcftZg1JYR7wnl+MmErn16IyKPzkybcW73/GwpyWRdWw49rqdTx43Ho/flxbh+0meyhp/CPKLNGvWdEBKfk8AjOYWErADJ7SDm5vQ+S22kVT07ZyPsHQ1ZNYImYSCUicWOpKkRzIYSzep//U0iIxOMJkdpdIoS2uTxOt6UHuW/MOnyjivBPPo9zeojMqQpp0xXSZ8kzkBhpr6TImJ2gxlRp6H8sgIwpEZyTSvAP28jAZQet1LqVZrSsUq+8TS4xqz/LDYMKIVxw0RYWwqeJ+NfSiCOWneTOgRupOfQ4eaPK8A2twDs0gmtoBMfgMM6BYZyDQngGlhPofxFP573c0fVbms/azHtF5zhjTbxViIrUyYgQfar3+/8SceK/FCK1KCyEcciEyavP87sJG8kdtA2PfKVNLcc+uZyswhCZMzRqzIhyy2y5ySPX93Frmq8xSaNGoWFRnvVLpk8yySzUySiUXn8lvtF7eHLeZorCMas4pKyoHjR1mWL+xnIA/xFKo9E8XSS/lnkDJ60+x33DN5Dbby81hxQTGFKGf0gFnsEhXIMqcQ0M4hkQxtsvRE7/CDndT1Ozww7u6/oNLWduY+7qU2wp1v9ae1gIMeL/ZSo64JdCiL4JIRZUCBGU5WEnrT3Hn6Zu4fYBG8kefhhPQRlOKz2OLCMvb0mHSZP3JOV+/stJy9O/ZbLBLRMM0gp00icaFtMuM32iTsYEBVuBrDd8nPvHruatw2Uy4CMWScQmylrIQZ3bqz/bDY0yPfhohDinBby8tZh/fWkLtXpup9bAE9QaUmKNetegCO4BUTz9FVz9FFx9FNy9KsnrG6JWt9PUareNH3VcyR8Hr6PXvN0sXHfWujErJ4akEMOFEG1kYmYhxF1CiLb/p+ATeZiVFDH5OhkQE2JiVIj5USEM6YFvLEuS/+Vp/jxpO7f32YK37348o87jLohY2VBsk3QyJ2lkTq66HJsxLUb69BgZU2KWkW8Zr1NjvE76eIOMy0wfp5E+RrGif7MmKtjHnCd3+FqGf3sUGfGnJ5Ojqj/j9wYyzWnIDDUICkPI7d/PT2nUn7OD27qvIq/XXvIGl+DvH8bbP4q7v4K7r4qrVwR3jzDuHgqe7hECXSrIe/ECNdsd4baW27m/w0YeH76VTnN28dqGMtafFaw/FTp2JKQFpSgqEuJUWIg9phADo7BWpl3XhZgXFmJLmRCHT8WSx6VDJy+x7lDgw6MGY748Q7OZO/nFwLXU6rqVQM8D+IeW4MoP4ZCrFpkSt8Aka6Kcxg0rcidzsgzjMkkv0Egbo5OWr5P2kkHaOJO0cQbpY3XSxxpkjJb7HwqZBSqOsefxDV5Ds0XbOCIja+S0r+u/r/67fW+gaeFfxZXgI6FY+CtNJI4Wk2CPCeOWn+JfR6ymZreN5PY+TvaAMvwDQrh6KTh6RnD1iODuruLrEcXbRcfzokaga5SczmH8rYsJtDhJoOkebm21lXvbreGP/TbScMwm2k/fwksfneKVb0tYuivKR/uifHEszocHNRYWhZm5PsiILy7RYPIO/m3oWn49bBv3D9hJ3ovb8Xbah6fHCbwDinENDVs1EDJlOvz8GI4xcRzj4jgKEtgnxnFMlJ8JMsaapI9QSRuhkz7KJD3fJC0/Zn1m5OtkjNHIHKViH63ifKkC26CNPD5vHWtCMXnfT6iJ2HgZPFr9d/veQO7zyyk5qlcOSaZMNZKKxCpFLCmn25XnDDq9tYd7+q4kr9cO8nqftApOe3pG8fTU8fXU8XfR8HY28HQ28cgKnJ113O0jeNsrBDqG8Lctxtf0BIHGB8lrspfaTYuo3XADtzVYQ53GG7izxQbuaLOB21qtp2bzDeS02EZOq90E2uzE234/no5H8XU7g7d3MY4+5dj6hbANDJM1JGoVxLKNMLGNjmPPT2Abk8DxUhLXWIFzdBzHMMO6zJk5VCNrhEnWyBiZI03SRxoWM0aZZMjLHqNklbUyHIN28ptpa1h2SSUsRCoqxHPVf6/vLYTQfmXGI0sMEf6hgXGnmtLeigtx7pyZTCw9EKTulLXc1nklud2OkNOtjOweKt4eUXzdonhl7d1OVfR11PG0U3F3UPG0l9U4Q/itWnwy6XIFvuZl5DQvI7tZMYGmlwg0L8HXshRf63IrA6e3Yxh/pzDujpV4u6u4uoex9whi6xXB3lshS1JWRB8ki2KaOIbFcIxM4ByVxDUyiXOENHwc+0ANW18V20Ad2xCDrOGXOeJvtI2Sxo/gGBXCO/ggD45bzUenw6gylW4iUbf6b/S9hjw1/O7/v+y0+YUQP9CFmHlMTTJzfTn/OnQDNTtsItDxEP6uZfi7KXg7q7jbRfF00PF3NPC10/C0UfC0CONpHsbfImLR1zyMr1kYf9MIgWaSCn6Zj79lFG+baJVgOkVxd1JxdIxi7xzF0S2KrZuKrbuGrUeUzN5Rsvrq2AYa2IfEcA5L4ByewDU8iXNQHHt/A1tfHWc/A+eAK1VTY9iHyL8fxSY5TLMue9pHRXGNiuAZfJR7R61l8XFVptGdKr/zd3+Lm6gSyKMRIf5yWIOxy07x6LCN3Np+G/72h/B1vECgQzmBdpX424TxtlbwtoziaS6p4msujV9FvzR6UwV/40hVccbmKv4WCu5WEdxtIrg7SAHoODvr2LtIGti7Gdh7VNHWy8DRW6ZrieEYYOLob2LvZ2Dro2HvqePopWPrLUe/XvXfBpjY+5s4Buo4Bqo4BinYB4exDY/gGhHE0/8wD+avY8HuYnllXuZQ9lT/7jdxGUKImjIzdnlKnNlZnGDmN2XULdzDbe3X4m+1Gb98d7c9ga/1BbwtyvG0COJrEa4a5c0UfHLUNw+R0yJCdtMQ2c2CZDdX8DaJWEJxtYniaqfhbm/g6mjg6BzD3jmGrYuBTRpfsqeBvZeJq3cMZ08DRzcNW+coGZ0U7J11XN1M7D0NbL11HH0M7H0NHJL9ozj6KzgHKLgHhfEMLcHTu4iHxqzhs/NVO1mGSB4If182ef4nIXfCTJHaoQpxbEepceHrkylGf3GRuhN28uNeG6jVeh2ehpvxNNpLduMz5Da9RHazSgLNKgg0LSfQpJLsxpX4GpbjaxzG2yiCr4WOu62Bq62Bu71p0dlBx/mijqeLgaerjruLFIeGs42Ko4WCo6WOs62BvZ2OTQqmi4mzaxxnjxiOnqZFp0zv1tfA2S+Ks38E14AQ/v4XyemziWdmb2PFhah0+N6MJ5MnlJgxs7i4+D/do7iJyyhW1RwhhEsI8QshxNRSIabuLNHOfXaghKnLTtB13i4aTtjO7/pt5762m6nVcD059TeT/fx23M/sxvX8CfKalJEny7Q2UKjZ1CSnZZzsljECLUyLvhYG3hY6/iYa/hciuOsGcT0XxFMvjOcFBWcjDUfzKhG4O8VxvhjD3SWGq5uBs7tu0d3TxNPbxNtbwdu3BHevw9zRZy09P9jHXk3IpV6hMEI/uG5i+29kyJlBZtuKCXGuMi6iR0JGdO3xUPTd9ee0N9YVM2v5RYYuOkGTgm08NrSIB9ocoeZTF6n9ZIhaj0eo+USUmo+r5P4pbDHwpzDex4J4f1+J/w9BfH8O439WxVtXxf2CjrOhjrOphruVgadDDFenGJ7OBq6uOs6uGs7uUdy9onh7hsjreo7cTpv55ag1zNh4hpJUKqYLsUI+97lw2Ff9u9zE/w9IIQB5VyiEqBUXYnhMiFmXzNSqoyG9YlepQb0Xt+G7ez93/CZIrZ+VUevBcmo+WE7ug0FyH6wk51dB/A+H8D0SIvBoCP8fI/ifVPA/q+F93sDTUMfTWMPTXMPT1sDZ0cTZScfd2cDdNYqnWxh/t1L8HQ/yg65raPnqNtaWp2RMQ1II0SAUCt10+K42ZHy+KeKyTjX1mm/Am3eAOveWU/veUm6Vn/dVkvdAkNyfhMj9RYjAryP4H46Q84hC9u8VAo8pBJ6K4qtn4K2v42mo4ZGzQMsotrZalQBeVPG9WIGn/UlyO2zht8PXM3X1WY7rSRnf+J4Q4p/qOvx1BzMZH7bzUFR5+I8bya19kjvuquDWu8uofW+Q2+4LUfv+ELV+EqbWzyLk/koh+1+j5D4SJef3Ktl/VC0BZNfT8T2v4m0Qxts0grtFGFfbMN725XhbnyTQcisP9F5Ll7cPsLkkJYM5ErqIfVv9WW7iGmHpZ2dLHvzFLm69/QJ33hOmzj0RbrvH4Pb7TW57QOPWn+rU/nmMmg/FyXs4Tu7v4uT80ST7CZPAszFLAIH6qlXcOad5iECLUvJan+K2Vrt4sMcmur1+gBVnDM4bqbAhxBE56isqrmF5t5v4G+Rx79wFBw/eddem4B13XAjeeU958Af3VAbvuEsL1rlXD9Z+IBKs9VMlWPPnejDvV1ow7zdaMO/f9GDe76PB3CfUYO4zoWBO3cpgXoPyYK3GF4I1G+wP3t1qe/CP/bYFe87bH/x0f0nwUkocjQvRXe5mynzK1Z/hJm7iJm7iJm7iJm7iJm7iusH/B99X4Rb36JVbAAAAAElFTkSuQmCC',
      longcat: 'data:image/png;base64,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',
      microsoft: 'data:image/png;base64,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',
      qwen: 'data:image/png;base64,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',
      deepseek: 'data:image/png;base64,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',
      hunyuan: 'data:image/png;base64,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',
      minimax: 'data:image/png;base64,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',
      kimi: 'data:image/png;base64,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',
      zhipu: 'data:image/png;base64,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',
      meta: 'data:image/png;base64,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',
      spark: 'data:image/png;base64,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',
      openbmb: 'data:image/png;base64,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',
    }

    var DICT = {
      zh: { nav: '本地模型', sideNav: '本地模型', processFoldCollapse: '收起过程', processFoldExpand: '展开过程', processFoldTitle: '收起当前对话的工具过程，只保留输入框和状态' },
      en: { nav: 'Local Models', sideNav: 'Local Models', processFoldCollapse: 'Fold process', processFoldExpand: 'Expand process', processFoldTitle: 'Collapse tool process for this chat and keep the composer/status visible' },
    }

    var S = {
      page: { maxWidth: 780, padding: '6px 0 42px', display: 'flex', flexDirection: 'column', gap: 14, fontSize: 13 },
      processFold: {
        display: 'inline-flex', alignItems: 'center', gap: 5, height: 24, padding: '0 9px',
        borderRadius: 999, border: '1px solid ' + tint(C.primary,22),
        background: C.surfaceGlass, color: BRAND, fontSize: 11.5,
        cursor: 'pointer', lineHeight: 1, fontFamily: 'inherit', whiteSpace: 'nowrap',
      },
      header: { display: 'flex', alignItems: 'flex-start', gap: 12, padding: '2px 0 4px' },
      mark: {
        width: 40, height: 40, borderRadius: 12, flex: 'none',
        display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
        background: 'linear-gradient(135deg,' + BRAND + ',' + TEAL + ')',
        boxShadow: '0 6px 18px ' + tint(C.primary,22), color: C.onPrimary,
      },
      title: { fontSize: 20, fontWeight: 680, margin: 0, letterSpacing: '-0.01em', lineHeight: 1.25 },
      subtitle: { fontSize: 12, lineHeight: 1.7, color: MUTED, marginTop: 3 },
      group: { display: 'flex', flexDirection: 'column', gap: 8 },
      grid2: { display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 8 },
      groupLabel: { fontSize: 11.5, fontWeight: 650, color: MUTED, padding: '2px 4px 0', letterSpacing: '0.02em' },
      groupCard: { border: '1px solid ' + LINE, borderRadius: 14, background: SURFACE, overflow: 'hidden', boxShadow: '0 6px 22px ' + C.shadowCard },
      vendorHead: { display: 'flex', alignItems: 'center', gap: 9, padding: '3px 2px 2px', marginTop: 2 },
      vendorLogo: {
        width: 32, height: 32, borderRadius: 10, flex: 'none', overflow: 'hidden',
        display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
        background: C.surfaceSolid, border: '1px solid ' + LINE_SOFT, boxShadow: '0 2px 7px ' + C.shadowSoft,
      },
      vendorLogoImg: { width: '100%', height: '100%', objectFit: 'contain', display: 'block' },
      vendorInitial: {
        width: 32, height: 32, borderRadius: 10, flex: 'none',
        display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
        background: 'linear-gradient(135deg, ' + tint(C.primary,16) + ', ' + tint(C.accent,12) + ')',
        color: BRAND, fontSize: 11, fontWeight: 750, letterSpacing: '0.02em',
      },
      vendorCount: {
        flex: 'none', fontSize: 10.5, lineHeight: '17px', padding: '0 8px', borderRadius: 999,
        border: '1px solid ' + LINE_SOFT, color: MUTED, background: SURFACE_1,
      },
      navRow: {
        width: '100%', display: 'flex', alignItems: 'center', gap: 12, padding: '12px 14px',
        background: 'transparent', border: 0, borderBottom: '1px solid ' + LINE_SOFT,
        color: 'inherit', textAlign: 'left', cursor: 'pointer', fontFamily: 'inherit',
      },
      navIcon: {
        width: 34, height: 34, borderRadius: 10, flex: 'none',
        display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
        background: tint(C.primary,10), color: BRAND,
      },
      navTitle: { fontSize: 13.5, fontWeight: 620, lineHeight: 1.35 },
      navDesc: { fontSize: 11.5, color: MUTED, lineHeight: 1.55, marginTop: 2 },
      arrow: { display: 'inline-block', width: 18, textAlign: 'center', fontSize: 18, color: MUTED, lineHeight: 1, flex: 'none', transformOrigin: '50% 50%' },
      card: {
        border: '1px solid ' + LINE, borderRadius: 13, background: SURFACE,
        padding: '14px 16px 15px', display: 'flex', flexDirection: 'column', gap: 10,
      },
      cardHead: { display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' },
      cardTitle: { fontSize: 13.5, fontWeight: 650, letterSpacing: '-0.005em' },
      cardSub: { fontSize: 11.5, lineHeight: 1.6, color: MUTED },
      metricRow: { display: 'flex', gap: 8, flexWrap: 'wrap' },
      metric: {
        flex: '1 1 120px', minWidth: 108, padding: '9px 11px',
        border: '1px solid ' + LINE_SOFT, borderRadius: 9, background: SURFACE_1, minHeight: 54,
      },
      metricVal: { fontSize: 16.5, lineHeight: '21px', fontWeight: 650, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' },
      metricLab: { fontSize: 10.5, lineHeight: '15px', color: MUTED, marginTop: 3, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' },
      rec: {
        border: '1px solid ' + tint(C.primary,28), borderRadius: 12, padding: '11px 13px',
        background: 'linear-gradient(180deg, ' + tint(C.primary,10) + ', ' + tint(C.accent,6) + ')',
        display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap',
      },
      btn: {
        padding: '6px 12px', borderRadius: 8, border: '1px solid ' + LINE,
        background: 'transparent', color: 'inherit', cursor: 'pointer',
        fontSize: 12, lineHeight: '18px', whiteSpace: 'nowrap', fontFamily: 'inherit',
      },
      btnMain: {
        padding: '7px 14px', borderRadius: 8, border: '1px solid ' + tint(C.primary,50),
        background: tint(C.primary,16), color: 'inherit', cursor: 'pointer',
        fontSize: 12, fontWeight: 600, lineHeight: '18px', whiteSpace: 'nowrap', fontFamily: 'inherit',
      },
      btnGhost: {
        padding: '5px 9px', borderRadius: 7, border: '1px solid ' + LINE_SOFT,
        background: 'transparent', color: MUTED, cursor: 'pointer', fontSize: 11.5, fontFamily: 'inherit',
      },
      btnDanger: {
        padding: '5px 10px', borderRadius: 7, border: '1px solid ' + tint(C.danger,35),
        background: 'transparent', color: BAD, cursor: 'pointer', fontSize: 11.5, fontFamily: 'inherit',
      },
      input: {
        flex: '1 1 160px', minWidth: 0, padding: '7px 9px', borderRadius: 8,
        border: '1px solid ' + LINE, background: 'transparent', color: 'inherit',
        fontSize: 12, outline: 'none', fontFamily: 'inherit',
      },
      select: {
        padding: '7px 9px', borderRadius: 8, border: '1px solid ' + LINE,
        background: 'transparent', color: 'inherit', fontSize: 12, fontFamily: 'inherit',
      },
      code: {
        fontFamily: 'ui-monospace,SFMono-Regular,Menlo,Consolas,monospace',
        fontSize: 11.5, padding: '6px 8px', borderRadius: 7,
        border: '1px solid ' + LINE_SOFT, background: SURFACE_1,
        wordBreak: 'break-all', lineHeight: 1.55,
      },
      row: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
      hint: { fontSize: 11.5, lineHeight: 1.65, color: MUTED },
      divider: { height: 1, background: LINE_SOFT, margin: '2px 0' },
      pill: { fontSize: 10.5, lineHeight: '16px', padding: '1px 7px', borderRadius: 999, border: '1px solid ' + LINE, color: MUTED, whiteSpace: 'nowrap' },
      vendorChip: {
        display: 'inline-flex', alignItems: 'center', gap: 6, padding: '5px 9px', borderRadius: 999,
        border: '1px solid ' + LINE_SOFT, background: SURFACE_1, color: SUB, cursor: 'pointer',
        fontFamily: 'inherit', fontSize: 11.5, fontWeight: 620, lineHeight: 1.2, whiteSpace: 'nowrap',
        transition: 'border-color .15s ease, background .15s ease, color .15s ease',
      },
      vendorChipOn: {
        borderColor: BRAND, background: tint(C.primary, 10), color: BRAND,
        boxShadow: '0 2px 8px ' + C.shadowSoft,
      },
      vendorDot: { width: 7, height: 7, borderRadius: 999, background: TEAL, flex: 'none' },
      statStrip: { display: 'flex', gap: 6, flexWrap: 'wrap', padding: '1px 0 0' },
      field: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
      fieldLabel: { fontSize: 12, color: SUB, minWidth: 108 },
      subHeader: { display: 'flex', flexDirection: 'column', gap: 4, padding: '2px 0 4px' },
      back: {
        display: 'inline-flex', alignItems: 'center', gap: 5, padding: '4px 8px 4px 2px',
        border: 0, background: 'transparent', color: BRAND, cursor: 'pointer',
        fontSize: 12, fontFamily: 'inherit', alignSelf: 'flex-start',
      },
      subTitle: { fontSize: 19, fontWeight: 680, margin: 0, letterSpacing: '-0.01em' },
      subDesc: { fontSize: 12, lineHeight: 1.7, color: MUTED, marginTop: 2 },
      toggleTrack: { width: 36, height: 20, borderRadius: 999, position: 'relative', border: 0, cursor: 'pointer', flex: 'none', transition: 'background .15s ease' },
      toggleKnob: { width: 16, height: 16, borderRadius: 999, background: C.onPrimary, position: 'absolute', top: 2, transition: 'left .15s ease', boxShadow: '0 1px 3px ' + C.shadowKnob },
      progressOuter: { height: 6, borderRadius: 999, background: C.borderSoft, overflow: 'hidden' },
      progressInner: { height: '100%', borderRadius: 999, background: 'linear-gradient(90deg,' + BRAND + ',' + TEAL + ')' },
      modelRow: { border: '1px solid ' + LINE_SOFT, borderRadius: 10, padding: '10px 11px', display: 'flex', flexDirection: 'column', gap: 8, background: SURFACE_1 },
      quantRow: { borderTop: '1px solid ' + LINE_SOFT, padding: '9px 2px', display: 'flex', flexDirection: 'column', gap: 6 },
      familyHead: {
        display: 'flex', alignItems: 'center', gap: 8, padding: '10px 12px',
        cursor: 'pointer', borderBottom: '1px solid ' + LINE_SOFT, background: SURFACE_1,
      },
      accordion: { border: '1px solid ' + LINE, borderRadius: 12, overflow: 'hidden', background: 'transparent' },
    }

    // ---------- 小工具 ----------
    function cls() { return Array.prototype.join.call(arguments, ' ') }
    function fmtSize(gb) {
      var n = Number(gb) || 0
      if (n >= 1024) return (n / 1024).toFixed(2) + ' TB'
      if (n >= 1) return n.toFixed(1) + ' GB'
      if (n > 0) return Math.round(n * 1024) + ' MB'
      return '—'
    }
    function fmtBytes(v) {
      var n = Number(v) || 0
      if (n >= 1073741824) return (n / 1073741824).toFixed(2) + ' GB'
      if (n >= 1048576) return (n / 1048576).toFixed(1) + ' MB'
      if (n >= 1024) return (n / 1024).toFixed(1) + ' KB'
      return n + ' B'
    }
    // C10-013：相对时间；超过 7 天转本地日期。
    function fmtRelativeTime(value) {
      var t = Date.parse(String(value || ''))
      if (!isFinite(t)) return String(value || '')
      var d = Date.now() - t
      if (d < 0) d = 0
      if (d < 60000) return '刚刚'
      if (d < 3600000) return Math.floor(d / 60000) + ' 分钟前'
      if (d < 86400000) return Math.floor(d / 3600000) + ' 小时前'
      if (d < 7 * 86400000) return Math.floor(d / 86400000) + ' 天前'
      try { return new Date(t).toLocaleDateString() } catch (e) { return String(value || '') }
    }
    function friendlyError(value) {
      var msg = String((value && value.message) || value || '').replace(/^Error:\s*/i, '').trim()
      if (!msg) return '操作失败，请重试。'
      if (/ECONNREFUSED|fetch failed|Failed to fetch|NetworkError/i.test(msg)) return '连不上本地服务：请确认插件服务已启动，或在「性能与资源」里重启网关。'
      if (/ECONNRESET|socket hang up/i.test(msg)) return '连接被中断了，请重试；如果反复出现，换小一点的模型或降低并发。'
      if (/ETIMEDOUT|timeout|超时/i.test(msg)) return '等待超时了，请稍后重试；大模型首次加载会更慢。'
      if (/ENOSPC|not enough space|磁盘空间/i.test(msg)) return '磁盘空间不足，请清理缓存或换一个数据目录。'
      if (/EACCES|EPERM|permission denied/i.test(msg)) return '没有文件权限，请换一个目录，或检查安全软件是否拦截。'
      if (/HTTP 401|invalid api key|unauthorized/i.test(msg)) return 'API Key 无效或已过期，请重新填写。'
      if (/HTTP 429|rate limit/i.test(msg)) return '请求太频繁，已被限流，请稍后再试。'
      return msg.length > 500 ? msg.slice(0, 500) + '…' : msg
    }
    function maskLaunchArgs(args) {
      var out = []
      var list = Array.isArray(args) ? args : []
      for (var i = 0; i < list.length; i += 1) {
        var a = String(list[i])
        if (a === '--api-key' || a === '--hf-token' || a === '--token') { out.push(a, '***'); i += 1; continue }
        if (/^--(?:api-key|hf-token|token)=/i.test(a)) { out.push(a.split('=')[0] + '=***'); continue }
        out.push(a)
      }
      return out
    }
    function fitSourceText(source) {
      if (source === 'manual') return '手工参数接管'
      if (source === 'config') return '配置指定'
      if (source === 'auto') return '自动判断'
      if (source === 'fallback') return 'OOM 回退 CPU'
      if (source === 'engine') return '硬盘直读不适用'
      return '未记录'
    }
    function fitModeText(fit) {
      if (!fit) return '未记录'
      var mode = fit.mode === 'on' ? '开（--fit on' + (fit.fitCtx ? '，最小 ' + fit.fitCtx : '') + '）' : fit.mode === 'off' ? '关（--fit off）' : '未知'
      return mode + ' · ' + fitSourceText(fit.source)
    }
    function fmtMemoryNode(mem) {
      if (!mem || !mem.available) return '未报告'
      var text = fmtSize(mem.gb)
      if (mem.nCtx) text += ' · ctx ' + mem.nCtx
      return text + (mem.source && mem.source !== 'effective' ? '（回退 ' + mem.source + '）' : '')
    }
    function fmtTokens(v) {
      var n = Math.max(0, Math.round(Number(v) || 0))
      if (n >= 1000000) return (Math.round((n / 1000000) * 100) / 100) + 'M'
      if (n >= 1000) return (Math.round((n / 1000) * 10) / 10) + 'K'
      return String(n)
    }
    function fmtSpeed(v) {
      var n = Number(v) || 0
      if (n >= 1048576) return (n / 1048576).toFixed(1) + ' MB/s'
      if (n >= 1024) return (n / 1024).toFixed(0) + ' KB/s'
      return n ? n + ' B/s' : '—'
    }
    function dlErrorText(job) {
      if (!job) return ''
      var code = job.errorCode || ''
      var map = {
        DISK_FULL: '磁盘空间不足，换个目录或清掉旧模型再试。',
        AUTH: '这个仓库需要登录或授权：检查设置里的 HF Token，或去仓库页申请访问。',
        RATE_LIMIT: '请求被限流：稍等几分钟，或换一个镜像源。',
        NOT_FOUND: '仓库或文件不存在：确认仓库名和量化档关键字。',
        CHECKSUM: '文件校验不通过：已保留 .part，点重试会重新下坏掉的部分。',
        NETWORK: '网络超时或被拦截：检查代理/防火墙，或换镜像源。',
        DOWNLOAD_FAILED: '下载失败：点重试；连续失败可导出诊断。'
      }
      var main = job.error || '下载失败'
      var advice = map[code] || '可重试；若持续失败，换源或检查网络。'
      return main + ' · ' + advice
    }
    function shortCpu(name) {
      var s = String(name || 'CPU')
      var m = s.match(/(i[3-9]-[0-9]{4,5}[A-Z]*|Ryzen\s+\d\s+\S+|Apple\s+M\d(?:\s+(?:Pro|Max|Ultra))?|Ultra\s+\d\s+\S+)/i)
      if (m) return m[1]
      return s.replace(/\(R\)|\(TM\)|CPU|Processor|@.*$/gi, '').trim().slice(0, 18)
    }
    function shortGpu(name) {
      return String(name || '').replace(/NVIDIA\s+GeForce\s+/i, '').replace(/AMD\s+Radeon\s+/i, '').replace(/Intel\(R\)\s+/i, '').slice(0, 20)
    }
    var VENDOR_ORDER = ['Qwen', 'DeepSeek', 'OpenAI', 'Google', 'SenseNova', 'Ming', 'Tencent', 'Meituan', 'Hunyuan', 'MiniMax', 'Moonshot', 'Spark', 'Meta', 'Microsoft', 'OpenBMB', 'Z.ai', '自定义', '在线更新']
    var CAP_LABELS = { tools: '工具调用', vision: '视觉', audio: '音频', reasoning: '推理' }
    var VENDOR_INFO = {
      Qwen: { name: 'Qwen · 阿里云', short: 'QW', logo: 'qwen' },
      DeepSeek: { name: 'DeepSeek · 深度求索', short: 'DS', logo: 'deepseek' },
      OpenAI: { name: 'OpenAI · GPT-OSS', short: 'AI', logo: 'openai' },
      Google: { name: 'Google · Gemma', short: 'G', logo: 'google' },
      SenseNova: { name: 'SenseNova · 商汤', short: 'SN', logo: 'sensenova' },
      Ming: { name: 'Ming · 蚂蚁 inclusionAI', short: 'MI', logo: 'ming' },
      Tencent: { name: '腾讯混元 · Hunyuan', short: '混', logo: 'hunyuan' },
      Meituan: { name: '美团 LongCat', short: 'LC', logo: 'longcat' },
      Hunyuan: { name: '腾讯混元', short: '混', logo: 'hunyuan' },
      MiniMax: { name: 'MiniMax', short: 'MM', logo: 'minimax' },
      Stability: { name: 'Stability AI', short: 'SA', logo: 'stability' },
      Tencent: { name: '腾讯混元 · Hunyuan', short: '混', logo: 'hunyuan' },
      Moonshot: { name: 'Kimi · 月之暗面', short: 'KM', logo: 'kimi' },
      Spark: { name: '讯飞星火 · Spark', short: '星', logo: 'spark' },
      Meta: { name: 'Meta Llama', short: 'M', logo: 'meta' },
      Microsoft: { name: 'Microsoft · 微软', short: 'MS', logo: 'microsoft' },
      OpenBMB: { name: 'OpenBMB · 面壁智能', short: '面', logo: 'openbmb' },
      'Z.ai': { name: '智谱 Z.ai', short: 'Z', logo: 'zhipu' },
      '自定义': { name: '自定义仓库', short: '＋', logo: '' },
      '在线更新': { name: '在线更新发现', short: 'ON', logo: '' },
    }
    function vendorInfo(vendor) {
      var raw = String(vendor || '').trim()
      var key = raw
      if (/qwen/i.test(raw)) key = 'Qwen'
      else if (/deepseek/i.test(raw)) key = 'DeepSeek'
      else if (/openai|gpt-oss|gpt oss/i.test(raw)) key = 'OpenAI'
      else if (/sensenova|商汤/i.test(raw)) key = 'SenseNova'
      else if (/ming-image|inclusionai|蚂蚁/i.test(raw)) key = 'Ming'
      else if (/meituan|longcat|美团/i.test(raw)) key = 'Meituan'
      else if (/tencent/i.test(raw)) key = 'Tencent'
      else if (/google|gemma/i.test(raw)) key = 'Google'
      else if (/hunyuan|混元/i.test(raw)) key = 'Hunyuan'
      else if (/minimax/i.test(raw)) key = 'MiniMax'
      else if (/moonshot|kimi/i.test(raw)) key = 'Moonshot'
      else if (/xinghuo|spark|讯飞|iflytek/i.test(raw)) key = 'Spark'
      else if (/meta|llama/i.test(raw)) key = 'Meta'
      else if (/microsoft|微软|phi/i.test(raw)) key = 'Microsoft'
      else if (/openbmb|面壁|minicpm/i.test(raw)) key = 'OpenBMB'
      else if (/z\.ai|zhipu|智谱|glm/i.test(raw)) key = 'Z.ai'
      else if (/自定义|custom/i.test(raw)) key = '自定义'
      else if (/在线/i.test(raw)) key = '在线更新'
      var meta = VENDOR_INFO[key] || { name: raw || '其他', short: (raw || '?').slice(0, 2), logo: '' }
      return { key: key, name: meta.name, short: meta.short, logo: meta.logo }
    }
    function vendorAvatar(vendor) {
      var vi = vendorInfo(vendor)
      if (vi.logo && VENDOR_LOGOS[vi.logo]) {
        return h('div', { style: S.vendorLogo }, h('img', { src: VENDOR_LOGOS[vi.logo], alt: vi.name, style: S.vendorLogoImg }))
      }
      return h('div', { style: S.vendorInitial }, vi.short)
    }
    function batchGroups(list) {
      var map = {}
      var order = []
      ;(list || []).forEach(function (f) {
        var vi = vendorInfo(f.vendor)
        if (!map[vi.key]) {
          map[vi.key] = { key: vi.key, info: vi, items: [] }
          order.push(vi.key)
        }
        map[vi.key].items.push(f)
      })
      var rank = {}
      for (var i = 0; i < VENDOR_ORDER.length; i++) rank[VENDOR_ORDER[i]] = i
      order.sort(function (a, b) {
        var ra = rank[a] == null ? 99 : rank[a]
        var rb = rank[b] == null ? 99 : rank[b]
        return ra - rb || a.localeCompare(b)
      })
      return order.map(function (key) {
        var g = map[key]
        g.items.sort(function (a, b) { return (Number(a.paramsB) || 0) - (Number(b.paramsB) || 0) || String(a.name).localeCompare(String(b.name)) })
        return g
      })
    }
    function versionText(v) {
      return String(v || '')
    }
    function pctText(v) {
      var n = Number(v) || 0
      return (Math.round(n * 10) / 10).toFixed(1) + '%'
    }
    function copyText(text, cb) {
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(String(text)).then(function () { cb && cb(true) }, function () { fallbackCopy(text, cb) })
          return
        }
      } catch (e) {}
      fallbackCopy(text, cb)
    }
    function fallbackCopy(text, cb) {
      try {
        var ta = document.createElement('textarea')
        ta.value = String(text)
        ta.style.position = 'fixed'
        ta.style.opacity = '0'
        document.body.appendChild(ta)
        ta.select()
        document.execCommand('copy')
        document.body.removeChild(ta)
        cb && cb(true)
      } catch (e) { cb && cb(false) }
    }
    function fitMeta(fit, tight) {
      if (fit === 'gpu') return { label: '显存够', color: GOOD, bg: tint(C.success,12) }
      if (fit === 'ram') return tight
        ? { label: '内存吃紧', color: WARN, bg: 'rgba(217,145,31,0.12)' }
        : { label: '内存可跑', color: GOOD, bg: tint(C.success,10) }
      if (fit === 'disk') return { label: '只能落盘', color: WARN, bg: tint(C.warning,10) }
      return { label: '空间不足', color: BAD, bg: tint(C.danger,10) }
    }
    function sourceLabel(id) {
      var m = { auto: '自动（推荐）', 'hf-mirror': 'hf-mirror 国内镜像', 'aifasthub': 'AIFastHub 国内镜像', modelscope: '魔搭 ModelScope', hf: 'HuggingFace 官方' }
      return m[id] || id || '自动'
    }
    function harnessLine(st) {
      if (!st) return '未接入'
      if (st.isLocalDefault) return '默认模型：' + (st.defaultModel || '') + ' · ' + (st.defaultReasoningEffort || '')
      if (st.configured) return '已接入 ' + st.modelCount + ' 个模型'
      return '未接入'
    }

    // 兼容旧版服务端/热更新中的半成品快照：缺字段时补默认值，避免整页渲染抛错后消失。
    function normalizeSnapshot(input) {
      var raw = input && typeof input === 'object' ? input : {}
      var cfg = Object.assign({}, raw.config || {})
      cfg.modelsDir = cfg.modelsDir || ''
      cfg.source = cfg.source || 'auto'
      cfg.runtime = Object.assign({ ctx: 1048576, kvCache: 'f16', mmap: true, autoStart: false }, cfg.runtime || {})
      cfg.harness = Object.assign({ reasoningEffort: 'medium', autoConnect: true }, cfg.harness || {})
      cfg.gateway = Object.assign({ showThinking: true }, cfg.gateway || {})
      cfg.download = Object.assign({ dir: '', concurrency: 1 }, cfg.download || {})
      var runtime = Object.assign({ installed: false, server: {} }, raw.runtime || {})
      runtime.server = Object.assign({ status: 'stopped', port: 18080, threads: 4 }, runtime.server || {})
      var disk = Object.assign({ modelsDir: cfg.modelsDir, freeGB: null, downloadDir: cfg.download.dir || cfg.modelsDir }, raw.disk || {})
      var apiService = Object.assign({ running: false, enabled: false, port: 18082, actualPort: 0, requests: 0, lanIPs: [], error: '' }, raw.apiService || {})
      // 服务关闭时服务端返回 port:null，界面仍应显示配置端口，而不是 null。
      if (!apiService.port) apiService.port = apiService.configuredPort || 18082
      var media = Object.assign({ modelsDir: '', families: [], jobs: [], totalFamilies: 0, installed: 0, downloadedGB: 0 }, raw.media || {})
      media.families = Array.isArray(media.families) ? media.families : []
      media.jobs = Array.isArray(media.jobs) ? media.jobs : []
      var gateway = Object.assign({ running: false, baseURL: '', actualPort: 0, port: 18081 }, raw.gateway || {})
      var harness = Object.assign({ configured: false, modelCount: 0, isLocalDefault: false }, raw.harness || {})
      return Object.assign({}, raw, {
        version: raw.version || 'unknown',
        config: cfg,
        runtime: runtime,
        disk: disk,
        apiService: apiService,
        media: media,
        gateway: gateway,
        harness: harness,
        models: Array.isArray(raw.models) ? raw.models : [],
        families: Array.isArray(raw.families) ? raw.families : [],
        sources: Array.isArray(raw.sources) ? raw.sources : [],
        mediaSources: Array.isArray(raw.mediaSources) ? raw.mediaSources : [],
        jobs: Array.isArray(raw.jobs) ? raw.jobs : [],
        recommended: raw.recommended || null,
      })
    }

    // ---------- 基础组件 ----------
    function Icon(props) {
      var size = props.size || 18
      var common = { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', style: props.style || {} }
      var paths = {
        chip: [h('rect', { key: 'r', x: 5, y: 5, width: 14, height: 14, rx: 3 }), h('rect', { key: 'i', x: 9, y: 9, width: 6, height: 6, rx: 1.5 }), h('path', { key: 'p', d: 'M9 2v3M12 2v3M15 2v3M9 19v3M12 19v3M15 19v3M2 9h3M2 12h3M2 15h3M19 9h3M19 12h3M19 15h3' })],
        download: [h('path', { key: 'l', d: 'M12 3v10' }), h('path', { key: 'a', d: 'M8 9l4 4 4-4' }), h('path', { key: 'b', d: 'M4 17v3h16v-3' })],
        folder: [h('path', { key: 'f', d: 'M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z' })],
        sliders: [h('path', { key: 'a', d: 'M4 7h10M18 7h2M4 12h4M12 12h8M4 17h13M20 17h0' }), h('circle', { key: 'c1', cx: 14, cy: 7, r: 2 }), h('circle', { key: 'c2', cx: 9, cy: 12, r: 2 }), h('circle', { key: 'c3', cx: 17, cy: 17, r: 2 })],
        speed: [h('path', { key: 'a', d: 'M4 14a8 8 0 1 1 16 0' }), h('path', { key: 'b', d: 'M12 14l4-5' }), h('path', { key: 'c', d: 'M5 19h14' })],
        server: [h('rect', { key: 'a', x: 3, y: 4, width: 18, height: 7, rx: 2 }), h('rect', { key: 'b', x: 3, y: 13, width: 18, height: 7, rx: 2 }), h('path', { key: 'c', d: 'M7 7.5h.01M7 17h.01M11 7.5h4M11 17h4' })],
        plug: [h('path', { key: 'a', d: 'M9 3v5M15 3v5M7 8h10v3a5 5 0 0 1-5 5v0a5 5 0 0 1-5-5z' }), h('path', { key: 'b', d: 'M12 16v5' })],
        info: [h('circle', { key: 'c', cx: 12, cy: 12, r: 9 }), h('path', { key: 'a', d: 'M12 10v6M12 7h.01' })],
        shield: [h('path', { key: 'a', d: 'M12 3l7 3v5c0 4.5-3 8.2-7 10-4-1.8-7-5.5-7-10V6z' }), h('path', { key: 'b', d: 'M9 12l2 2 4-4' })],
        globe: [h('circle', { key: 'c', cx: 12, cy: 12, r: 9 }), h('path', { key: 'a', d: 'M3 12h18M12 3c2.8 3.2 2.8 14.8 0 18M12 3c-2.8 3.2-2.8 14.8 0 18' })],
        back: [h('path', { key: 'a', d: 'M15 5l-7 7 7 7' })],
        play: [h('path', { key: 'a', d: 'M8 5l11 7-11 7z', fill: 'currentColor', stroke: 'none' })],
        stop: [h('rect', { key: 'a', x: 6, y: 6, width: 12, height: 12, rx: 2, fill: 'currentColor', stroke: 'none' })],
        refresh: [h('path', { key: 'a', d: 'M20 12a8 8 0 1 1-2.3-5.7' }), h('path', { key: 'b', d: 'M20 4v5h-5' })],
        trash: [h('path', { key: 'a', d: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5' })],
        open: [h('path', { key: 'a', d: 'M14 4h6v6M20 4l-8 8' }), h('path', { key: 'b', d: 'M19 13v5a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h5' })],
        check: [h('path', { key: 'a', d: 'M5 12l4 4L19 6' })],
        plus: [h('path', { key: 'a', d: 'M12 5v14M5 12h14' })],
        image: [h('rect', { key: 'a', x: 3, y: 4, width: 18, height: 16, rx: 2.5 }), h('circle', { key: 'b', cx: 8.5, cy: 9.5, r: 1.6 }), h('path', { key: 'c', d: 'M4 17l5-5 4 4 3-2 4 3' })],
        video: [h('rect', { key: 'a', x: 3, y: 6, width: 13, height: 12, rx: 2.5 }), h('path', { key: 'b', d: 'M16 10l5-3v10l-5-3z' })],
        key: [h('circle', { key: 'a', cx: 8, cy: 12, r: 4 }), h('path', { key: 'b', d: 'M11.5 12H21M18 12v3M15 12v2' })],
        list: [h('path', { key: 'a', d: 'M4 6h16M4 12h16M4 18h10' })],
        spark: [h('path', { key: 'a', d: 'M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z' }), h('path', { key: 'b', d: 'M19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8z' })],
      }
      return h('svg', common, paths[props.name] || paths.chip)
    }

    function Pill(props) {
      return h('span', { style: Object.assign({}, S.pill, props.style || {}, { color: props.color || MUTED, background: props.bg || 'transparent' }) }, props.children)
    }
    function FitPill(props) {
      var m = fitMeta(props.fit, props.tight)
      return h(Pill, { color: m.color, bg: m.bg }, m.label)
    }
    function Badge(props) {
      return h(Pill, { color: props.color || MUTED, bg: props.bg || 'transparent' }, props.children)
    }
    // AnimateDiff 只是已归档的实验权重，未接入 Harness 视频推理，不能标成“生视频”。
    function MediaKindBadge(props) {
      var f = props.f || {}
      if (f.id === 'animatediff-sd15-v2') {
        return h(Badge, { color: WARN, bg: tint(C.warning,10) }, '实验归档')
      }
      return h(Badge, {
        color: f.kind === 'video' ? BRAND : TEAL,
        bg: f.kind === 'video' ? tint(C.primary,10) : tint(C.accent,10),
      }, f.kind === 'video' ? '生视频' : '生图')
    }
    function Toggle(props) {
      return h('button', {
        type: 'button', role: 'switch', 'aria-checked': props.on ? 'true' : 'false',
        onClick: props.disabled ? null : function () { props.onChange && props.onChange(!props.on) },
        style: Object.assign({}, S.toggleTrack, { background: props.on ? 'rgba(77,107,254,0.78)' : 'rgba(128,128,128,0.30)', opacity: props.disabled ? 0.5 : 1 }),
      }, h('span', { style: Object.assign({}, S.toggleKnob, { left: props.on ? 18 : 2 }) }))
    }
    function ParamDiff(props) {
      var restart = props.restart !== false
      return h('div', { style: Object.assign({}, S.hint, { marginTop: 4, color: props.changed ? WARN : SUB }) },
        '当前 ' + (props.current == null || props.current === '' ? '—' : props.current) +
        ' → 保存后 ' + (props.next == null || props.next === '' ? '—' : props.next) +
        (restart ? '（重启模型生效）' : '（立即生效）') +
        (props.source ? ' · 来源：' + props.source : '')
      )
    }
    function Field(props) {
      return h('label', { style: Object.assign({}, S.field, props.style || {}) },
        h('span', { style: S.fieldLabel }, props.label),
        props.children
      )
    }
    function Card(props) {
      return h('div', { style: Object.assign({}, S.card, props.style || {}) },
        props.title ? h('div', { style: S.cardHead }, h('div', { style: S.cardTitle }, props.title), props.extra || null) : null,
        props.sub ? h('div', { style: S.cardSub }, props.sub) : null,
        props.children
      )
    }
    function SubHeader(props) {
      return h('div', null,
        h('button', { type: 'button', style: S.back, onClick: props.onBack, 'aria-label': '返回设置首页' }, h(Icon, { name: 'back', size: 15 }), '设置'),
        h('div', { style: S.subHeader },
          h('h2', { style: S.subTitle }, props.title),
          props.sub ? h('div', { style: S.subDesc }, props.sub) : null
        )
      )
    }
    function Bar(props) {
      var p = Math.max(0, Math.min(100, Number(props.percent) || 0))
      return h('div', { style: S.progressOuter }, h('div', { style: Object.assign({}, S.progressInner, { width: p + '%' }) }))
    }
    function Toast(props) {
      if (!props.toast) return null
      return h('div', {
        role: 'status', 'aria-live': 'polite', 'aria-atomic': 'true',
        style: {
          position: 'fixed', right: 26, bottom: 26, zIndex: 2147483000,
          padding: '10px 15px', borderRadius: 10,
          background: props.toast.bad ? 'rgba(229,72,77,0.94)' : 'rgba(30,34,44,0.94)',
          color: '#fff', fontSize: 12, lineHeight: 1.5, maxWidth: 380,
          boxShadow: '0 10px 30px rgba(0,0,0,0.24)', whiteSpace: 'pre-wrap',
        },
      }, props.toast.msg)
    }

    function request(action) {
      return fetch(CONFIG_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(action || {}),
      }).then(function (r) {
        return r.json().catch(function () { return { ok: false, error: 'HTTP ' + r.status } })
      })
    }

    function useSnapshot(interval) {
      var s = React.useState(null)
      var snap = s[0]
      var setSnap = s[1]
      var e = React.useState(null)
      var error = e[0]
      var setError = e[1]
      var l = React.useState(true)
      var loading = l[0]
      var setLoading = l[1]
      var snapRef = React.useRef(null)
      var loadingRef = React.useRef(false)
      var timerRef = React.useRef(null)
      function load(light) {
        // 同一时刻只允许一个快照请求，避免慢请求叠加把设置页拖到几秒才响应。
        if (loadingRef.current) return Promise.resolve(snapRef.current)
        loadingRef.current = true
        var url = CONFIG_URL + (light ? '?scope=light' : '')
        return fetch(url, { cache: 'no-store' })
          .then(function (r) { return r.json() })
          .then(function (j) {
            if (j && j.ok !== false) {
              var base = snapRef.current || {}
              var next = normalizeSnapshot(j.light ? Object.assign({}, base, j, {
                runtime: Object.assign({}, base.runtime || {}, j.runtime || {}),
                lab: Object.assign({}, base.lab || {}, j.lab || {}),
                service: Object.assign({}, base.service || {}, j.service || {})
              }) : j)
              snapRef.current = next
              setSnap(next)
              setError(null)
            } else {
              setError((j && j.error) || '读取快照失败')
            }
            return snapRef.current
          })
          .catch(function (err) { setError(err.message || String(err)); return snapRef.current })
          .finally(function () { loadingRef.current = false; setLoading(false) })
      }
      React.useEffect(function () {
        var alive = true
        function schedule() {
          if (!alive) return
          clearTimeout(timerRef.current)
          var hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden'
          var st = snapRef.current
          var srv = st && st.runtime && st.runtime.server
          var active = Boolean(st && (((srv && srv.status === 'starting') || (srv && srv.status === 'loading')) || (st.service && st.service.syncing)))
          var base = Number(interval) || 5000
          // 页面隐藏时几乎不轮询；模型加载/同步时 3 秒；空闲时 12 秒。
          var delay = hidden ? 30000 : active ? Math.min(3000, base) : Math.max(12000, base)
          timerRef.current = setTimeout(function () { load(!hidden && !active).then(schedule, schedule) }, delay)
        }
        function onVisible() {
          if (!alive) return
          if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
            load().then(schedule, schedule)
          } else {
            schedule()
          }
        }
        load().then(schedule, schedule)
        if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible)
        return function () {
          alive = false
          clearTimeout(timerRef.current)
          if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible)
        }
      }, [])
      return { snap: snap, error: error, loading: loading, reload: load }
    }

    function useRunner(reload, setToast) {
      var busyState = React.useState(false)
      var busy = busyState[0]
      var setBusy = busyState[1]
      function busyButton(on) {
        try {
          var b = Date.now() - (window.__dslLastBtnAt || 0) < 2000
            ? window.__dslLastBtn
            : document.activeElement
          if (!b || b.tagName !== 'BUTTON' || !b.closest('.dsl-local-llm')) return
          var n = Number(b.getAttribute('data-dsl-busy') || 0) + (on ? 1 : -1)
          if (n > 0) {
            b.setAttribute('data-dsl-busy', String(n))
            b.setAttribute('aria-busy', 'true')
          } else {
            b.removeAttribute('data-dsl-busy')
            b.removeAttribute('aria-busy')
          }
        } catch (e) {}
      }
      function run(action, okMsg) {
        setBusy(true)
        busyButton(true)
        return request(action).then(function (j) {
          if (j && j.canceled) return j
          if (!j || j.ok === false) {
            var jmsg = friendlyError((j && j.error) || '操作失败')
            setToast({ msg: jmsg, bad: true })
            throw new Error(jmsg)
          }
          if (okMsg) setToast({ msg: okMsg })
          if (reload) reload()
          return j
        }).catch(function (e) {
          if (!e.__shown) setToast({ msg: friendlyError(e), bad: true })
          throw e
        }).finally(function () {
          setBusy(false)
          busyButton(false)
        })
      }
      return { busy: busy, run: run }
    }

    // ---------- 对话框里的本地创作：按钮 + 浅蓝等待/结果卡 ----------
    var MEDIA_UI = { busy: '', error: '', errorAt: 0, videoFamily: '' }
    function notifyMediaUi() {
      try { window.dispatchEvent(new CustomEvent('dsl-media-ui')) } catch (e) {}
    }
    function mediaToast(msg) {
      MEDIA_UI.error = String(msg || '')
      MEDIA_UI.errorAt = Date.now()
      notifyMediaUi()
    }
    function useMediaUiVersion() {
      var st = React.useState(0)
      var setV = st[1]
      React.useEffect(function () {
        function bump() { setV(function (v) { return v + 1 }) }
        window.addEventListener('dsl-media-ui', bump)
        return function () { window.removeEventListener('dsl-media-ui', bump) }
      }, [])
      return st[0]
    }
    function readComposerPrompt() {
      try {
        var card = document.querySelector('[data-composer-card]')
        var root = card || document
        var ed = root.querySelector('[data-composer-input="true"]') || root.querySelector('[contenteditable="true"], [contenteditable="plaintext-only"]')
        if (ed) {
          var text = String(ed.innerText || ed.textContent || '').replace(/\u00a0/g, ' ').trim()
          if (text) return text
        }
        var ta = root.querySelector('textarea')
        if (ta && String(ta.value || '').trim()) return String(ta.value).trim()
        // 某些会话里输入编辑器被替换成隐藏副本，退回到全页面第一个有内容的可见编辑器。
        var all = document.querySelectorAll('[data-composer-input="true"], [contenteditable="true"], [contenteditable="plaintext-only"], textarea')
        for (var i = 0; i < all.length; i++) {
          var node = all[i]
          if (!node || node.offsetParent === null) continue
          var val = node.tagName === 'TEXTAREA' ? String(node.value || '') : String(node.innerText || node.textContent || '')
          val = val.replace(/\u00a0/g, ' ').trim()
          if (val) return val
        }
      } catch (e) {}
      return ''
    }
    function fmtLen(sec) {
      sec = Math.max(0, Math.round(Number(sec) || 0))
      if (sec < 60) return sec + ' 秒'
      return Math.floor(sec / 60) + ' 分 ' + (sec % 60) + ' 秒'
    }
    // 生成入口只保留在 Harness 模型下拉里，输入框不再挂「生图 / 生视频」按钮。

    // 生成卡片不浮在输入框上：直接插到消息流末尾，做成 Harness「思考」折叠块的形态。
    var MEDIA_THINK_HOST = 'data-dsl-media-think-host'

    function findChatColumn() {
      try {
        var all = [].slice.call(document.querySelectorAll('[class*="V4vHZW_column"]'))
        var best = null
        for (var i = 0; i < all.length; i += 1) {
          var c = all[i]
          if (!c || c.offsetParent === null) continue
          var r = c.getBoundingClientRect()
          if (r.width < 260 || r.height < 120) continue
          if (!best || r.width * r.height > best.w * best.h) best = { col: c, w: r.width, h: r.height }
        }
        return best ? best.col : null
      } catch (e) { return null }
    }

    function chatScroller(col) {
      try {
        var p = col && col.parentElement
        if (p && /V4vHZW_scroll/.test(String(p.className))) return p
        return col ? col.closest('[class*="V4vHZW_scroll"]') : null
      } catch (e) { return null }
    }

    function scrollChatToBottom(col, force) {
      var sc = chatScroller(col)
      if (!sc) return
      var near = sc.scrollHeight - sc.scrollTop - sc.clientHeight < 140
      if (!force && !near) return
      try { sc.scrollTop = sc.scrollHeight } catch (e) {}
    }

    function placeMediaThinkHost(host, forceScroll) {
      var col = findChatColumn()
      if (!col || !host) return null
      if (host.parentElement !== col || host.nextSibling) {
        try { col.appendChild(host) } catch (e) { return null }
        scrollChatToBottom(col, true)
      } else if (forceScroll) {
        scrollChatToBottom(col, true)
      }
      return col
    }

    function mrEl(tag, cls, text) {
      var d = document.createElement(tag)
      if (cls) d.className = cls
      if (text != null) d.textContent = String(text)
      return d
    }

    function mrSvg() {
      var ns = 'http://www.w3.org/2000/svg'
      var svg = document.createElementNS(ns, 'svg')
      svg.setAttribute('width', '14')
      svg.setAttribute('height', '14')
      svg.setAttribute('viewBox', '0 0 16 16')
      svg.setAttribute('aria-hidden', 'true')
      var path = document.createElementNS(ns, 'path')
      path.setAttribute('d', 'M8 1.4l1.55 5.05L14.6 8l-5.05 1.55L8 14.6 6.45 9.55 1.4 8l5.05-1.55z')
      path.setAttribute('fill', 'currentColor')
      svg.appendChild(path)
      return svg
    }

    function buildMediaThink(host, cur, expanded, toggle, dismiss) {
      host.innerHTML = ''
      var box = mrEl('div', 'dsl-media-think')
      box.setAttribute('data-status', cur.status)
      box.setAttribute('data-mode', cur.mode === 'video' ? 'video' : 'image')
      var head = mrEl('div', 'dsl-mt-head')
      head.setAttribute('role', 'button')
      head.setAttribute('tabindex', '0')
      head.setAttribute('aria-expanded', expanded ? 'true' : 'false')
      var icon = mrEl('span', 'dsl-mt-icon')
      icon.appendChild(mrSvg())
      var title = mrEl('span', 'dsl-mt-title', cur.status === 'running' ? '正在思考' : cur.status === 'done' ? '已完成' : '生成失败')
      var sep = mrEl('span', 'dsl-mt-sep')
      var sum = mrEl('span', 'dsl-mt-sum')
      var chev = mrEl('span', 'dsl-mt-chev', '⌄')
      var right = mrEl('span', 'dsl-mt-right')
      head.appendChild(icon); head.appendChild(title); head.appendChild(sep); head.appendChild(sum); head.appendChild(right); head.appendChild(chev)
      var body = mrEl('div', 'dsl-mt-body')
      body.style.display = expanded ? 'block' : 'none'
      var view = { host: host, box: box, head: head, title: title, sum: sum, chev: chev, body: body, right: right }
      head.addEventListener('click', function (e) {
        if (e && e.target && e.target.closest && e.target.closest('[data-dsl-mt-close]')) return
        toggle()
      })
      head.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle() }
      })
      if (cur.status === 'done' || cur.status === 'error') {
        var close = mrEl('button', 'dsl-mt-close', '关闭')
        close.type = 'button'
        close.setAttribute('data-dsl-mt-close', '1')
        close.addEventListener('mousedown', function (e) { e.preventDefault() })
        close.addEventListener('click', function (e) { e.preventDefault(); e.stopPropagation(); dismiss() })
        right.appendChild(close)
      } else {
        var live = mrEl('span', 'dsl-mt-live', '进行中')
        live.style.display = 'none'
        right.appendChild(live)
        view.live = live
      }
      if (cur.status === 'running') {
        var bar = mrEl('div', 'dsl-mt-bar')
        var fill = mrEl('i', 'dsl-mt-fill')
        bar.appendChild(fill)
        var meta = mrEl('div', 'dsl-mt-meta')
        var pct = mrEl('strong', 'dsl-mt-pct', '2%')
        var elapsed = mrEl('span', 'dsl-mt-elapsed', '已用 0 秒')
        var spec = mrEl('span', 'dsl-mt-spec')
        meta.appendChild(pct); meta.appendChild(elapsed); meta.appendChild(spec)
        var log = mrEl('div', 'dsl-mt-log', '正在加载本地模型，CPU 推理需要一点时间…')
        var foot = mrEl('div', 'dsl-mt-foot')
        foot.appendChild(mrEl('span', 'dsl-mt-hint', '不要关闭 Harness'))
        foot.appendChild(mrEl('span', 'dsl-mt-hint', cur.mode === 'video' ? 'SD-Turbo 静帧 + 本地运镜' : 'SD-Turbo · 本地推理'))
        body.appendChild(bar); body.appendChild(meta); body.appendChild(log); body.appendChild(foot)
        view.fill = fill; view.pct = pct; view.elapsed = elapsed; view.spec = spec; view.log = log
      } else if (cur.status === 'done') {
        var url = '/api/local-llm/media-output?name=' + encodeURIComponent(cur.name || '')
        var media = mrEl('div', 'dsl-mt-media')
        if (cur.mode === 'video') {
          var video = mrEl('video', 'dsl-mt-video')
          video.controls = true
          video.preload = 'metadata'
          video.playsInline = true
          video.src = url
          media.appendChild(video)
        } else {
          var img = mrEl('img', 'dsl-mt-img')
          img.src = url
          img.alt = cur.prompt || '本地生成的图片'
          img.loading = 'lazy'
          media.appendChild(img)
        }
        var file = mrEl('div', 'dsl-mt-file')
        file.appendChild(mrEl('span', 'dsl-mt-name', cur.name || ''))
        var a = mrEl('a', 'dsl-mt-download', '下载')
        a.href = url
        a.download = cur.name || ''
        file.appendChild(a)
        var doneFoot = mrEl('div', 'dsl-mt-foot')
        doneFoot.appendChild(mrEl('span', 'dsl-mt-hint', (cur.prompt || '本地生成').slice(0, 60)))
        doneFoot.appendChild(mrEl('span', 'dsl-mt-hint', (cur.width || 512) + '×' + (cur.height || 512) + (cur.mode === 'video' ? ' · 3 秒' : '')))
        body.appendChild(media); body.appendChild(file); body.appendChild(doneFoot)
      } else {
        var err = mrEl('div', 'dsl-mt-error', cur.error || '未知错误')
        var missing = /还没下载|未下载|下载完整/.test(String(cur.error || ''))
        var errHint = mrEl('div', 'dsl-mt-log', missing
          ? '先在「本地模型 → 下载模型」里下载这个视频权重，再回到 Harness 选中它发送。'
          : '可以调小尺寸或步数后重试；设置页能看到引擎日志。')
        body.appendChild(err); body.appendChild(errHint)
      }
      box.appendChild(head); box.appendChild(body); host.appendChild(box)
      return view
    }

    function LocalMediaOverlay() {
      useMediaUiVersion()
      var st = React.useState(null)
      var snap = st[0]
      var setSnap = st[1]
      var snapRef = React.useRef(null)
      var dismissedState = React.useState('')
      var dismissed = dismissedState[0]
      var setDismissed = dismissedState[1]
      var tickState = React.useState(Date.now())
      var tick = tickState[0]
      var setTick = tickState[1]
      var hostRef = React.useRef(null)
      var viewRef = React.useRef(null)
      var keyRef = React.useRef('')
      var expandedRef = React.useRef(true)

      React.useEffect(function () {
        var alive = true
        var loading = false
        var host = document.createElement('div')
        host.setAttribute(MEDIA_THINK_HOST, '1')
        host.className = 'dsl-media-think-host'
        host.style.cssText = 'width:100%;box-sizing:border-box;flex:none;'
        hostRef.current = host
        placeMediaThinkHost(host, true)

        function load() {
          if (loading) return Promise.resolve(snapRef.current)
          loading = true
          // 只取媒体状态，避免为了底部生成卡每 1.5 秒重扫全部模型/硬件。
          return fetch(CONFIG_URL + '?scope=media', { cache: 'no-store' })
            .then(function (r) { return r.json() })
            .then(function (j) {
              if (alive && j && j.ok !== false) { snapRef.current = j; setSnap(j) }
              return snapRef.current
            })
            .catch(function () { return snapRef.current })
            .finally(function () { loading = false })
        }
        var pollTimer = null
        function schedule() {
          if (!alive) return
          clearTimeout(pollTimer)
          var hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden'
          var cur = snapRef.current && snapRef.current.media && snapRef.current.media.engine && snapRef.current.media.engine.current
          var active = Boolean(cur && cur.status === 'running')
          // 只有真的在生成时才 1.5 秒刷新；空闲 10 秒，页面隐藏 30 秒。
          var delay = hidden ? 30000 : active ? 1500 : 10000
          pollTimer = setTimeout(function () { load().then(schedule, schedule) }, delay)
        }
        function onVisible() {
          if (!alive) return
          if (typeof document !== 'undefined' && document.visibilityState === 'visible') load().then(schedule, schedule)
          else schedule()
        }
        load().then(schedule, schedule)
        if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible)
        var clock = setInterval(function () { setTick(Date.now()) }, 3000)
        var keep = setInterval(function () { if (alive && host && !host.isConnected) placeMediaThinkHost(host, false) }, 900)
        return function () {
          alive = false
          clearTimeout(pollTimer); clearInterval(clock); clearInterval(keep)
          if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible)
          try { if (host && host.parentElement) host.parentElement.removeChild(host) } catch (e) {}
          hostRef.current = null
          viewRef.current = null
          keyRef.current = ''
        }
      }, [])

      var engine = snap && snap.media && snap.media.engine
      var cur = engine && engine.current
      var host = hostRef.current

      // 生成完成后，底部这张状态卡会自动收起；聊天里的结果卡仍然保留。
      React.useEffect(function () {
        if (!cur || cur.status !== 'done' || !cur.name) return
        var timer = setTimeout(function () { setDismissed(cur.name) }, 2400)
        return function () { clearTimeout(timer) }
      }, [cur && cur.status, cur && cur.name])

      React.useEffect(function () {
        if (!host) return
        var toastVisible = MEDIA_UI.error && tick - MEDIA_UI.errorAt < 9000
        if (!cur) {
          host.style.display = 'none'
          return
        }
        var finished = Date.parse(cur.finishedAt) || 0
        if (cur.status === 'done' && finished && tick - finished > 10 * 60 * 1000) {
          host.style.display = 'none'
          return
        }
        var dismissKey = cur.status === 'error' ? 'error:' + cur.startedAt : cur.name
        if ((cur.status === 'done' || cur.status === 'error') && dismissed === dismissKey) {
          host.style.display = 'none'
          return
        }
        host.style.display = 'block'
        var key = [cur.status, cur.mode, cur.startedAt || '', cur.name || ''].join('|')
        if (key !== keyRef.current || !viewRef.current) {
          viewRef.current = buildMediaThink(host, cur, expandedRef.current, function () {
            expandedRef.current = !expandedRef.current
            var v = viewRef.current
            if (v) {
              v.body.style.display = expandedRef.current ? 'block' : 'none'
              v.head.setAttribute('aria-expanded', expandedRef.current ? 'true' : 'false')
              v.chev.textContent = expandedRef.current ? '⌄' : '›'
              if (expandedRef.current) scrollChatToBottom(findChatColumn(), true)
            }
          }, function () { setDismissed(dismissKey) })
          keyRef.current = key
          scrollChatToBottom(findChatColumn(), true)
        }
        var v = viewRef.current
        if (!v) return
        var isVideo = cur.mode === 'video'
        var elapsed = Math.max(0, (tick - (Date.parse(cur.startedAt) || tick)) / 1000)
        var percent = Math.round(Math.min(96, Math.max(2, Number(cur.percent) || 2)))
        if (cur.status === 'running') {
          var warming = percent <= 2
          v.box.setAttribute('data-warming', warming ? '1' : '0')
          v.title.textContent = '正在思考'
          v.sum.textContent = warming
            ? '正在载入本地模型 · ' + (cur.modelName || (isVideo ? '本地视频' : 'SD-Turbo')) + ' · ' + (cur.width || 512) + '×' + (cur.height || 512)
            : '正在生成' + (isVideo ? '视频' : '图片') + ' · ' + percent + '% · ' + (cur.modelName || (isVideo ? '本地视频' : 'SD-Turbo')) + ' · ' + (cur.width || 512) + '×' + (cur.height || 512)
          v.pct.textContent = warming ? '准备中' : percent + '%'
          v.fill.style.width = (warming ? 42 : percent) + '%'
          v.elapsed.textContent = '已用 ' + fmtLen(elapsed)
          v.spec.textContent = isVideo ? (cur.frames || 24) + ' 帧 · ' + (cur.fps || 8) + 'fps · 本地推理' : 'CPU 推理'
          v.log.textContent = cur.lastLine ? String(cur.lastLine).slice(0, 160) : '正在加载本地模型，CPU 推理需要一点时间…'
          if (v.live) v.live.textContent = percent + '%'
          if (testToast(v, toastVisible)) { /* 复用思考块的日志区域提示 */ }
          if (expandedRef.current) scrollChatToBottom(findChatColumn(), false)
        } else if (cur.status === 'done') {
          v.title.textContent = '已完成'
          v.sum.textContent = (isVideo ? '视频' : '图片') + '已生成 · ' + fmtLen((cur.elapsedMs || 0) / 1000) + ' · ' + (cur.width || 512) + '×' + (cur.height || 512)
          v.chev.textContent = expandedRef.current ? '⌄' : '›'
        } else {
          v.title.textContent = '生成失败'
          v.sum.textContent = '本地生成失败 · ' + String(cur.error || '未知错误').slice(0, 40)
          v.chev.textContent = expandedRef.current ? '⌄' : '›'
        }
      }, [snap, tick, dismissed])

      function testToast(v, visible) {
        try {
          if (!visible) return false
          v.log.textContent = '提示：' + String(MEDIA_UI.error || '')
          v.log.style.color = '#b4541f'
          return true
        } catch (e) { return false }
      }
      return null
    }

    // ---------- 模型菜单里的本地上下文滑条 ----------
    var CONTEXT_PRESETS = [
      { value: 65536, short: '65K', tone: '快速' },
      { value: 262144, short: '256K', tone: '长文' },
      { value: 1048576, short: '1M', tone: '超长' },
    ]

    function contextPresets(native, actual) {
      var max = Number(native) || 0
      var live = Number(actual) || 0
      var out = CONTEXT_PRESETS.filter(function (p) { return !max || p.value <= max })
      if (max && !out.some(function (p) { return p.value === max })) out.push({ value: max, short: Math.round(max / 1024) + 'K', tone: '最大' })
      // 运行中的实际窗口可能被内存压到 8K；如果只显示最近的 65K 档，用户会以为
      // 滑块选的是 65K、下面却写实际 8K，数字看起来在跳。把实际值也做成一档。
      if (live > 0 && !out.some(function (p) { return p.value === live })) {
        out.push({ value: live, short: live >= 1024 ? Math.round(live / 1024) + 'K' : String(live), tone: '实际' })
      }
      out.sort(function (a, b) { return a.value - b.value })
      if (!out.length) out.push({ value: max || 1048576, short: max ? Math.round(max / 1024) + 'K' : '最大', tone: '最大' })
      return out
    }

    function shortCtx(n) {
      var v = Number(n) || 0
      if (!v) return '未知'
      if (v >= 1024) return Math.round(v / 1024) + 'K'
      return String(v)
    }

    // 本地模型在 CPU 上会连续产出几十个 glob/read/write 步骤；DSH 在
    // “liveProcess”期间强制展开过程。这里在输入框 dock 提供一个手动折叠按钮：
    // 只给 documentElement 挂一个 class，不改 DSH 的 React 状态，展开/收起都即时生效。
    function processFoldNodes() {
      try {
        if (typeof document === 'undefined' || !document.querySelectorAll) return []
        return document.querySelectorAll('[data-chat-flow-kind="turn-process"]')
      } catch (e) { return [] }
    }

    // 本地模型写大文件时，DSH 的工具卡只有一个“写入”标题；这里在聊天末尾
    // 挂一张实时“编写信息”卡：文件路径、已生成字符数、耗时和内容预览。
    // 数据由网关从 SSE 的 write tool_call 增量参数里提取，不复制整份文件。
    function fmtWriteChars(n) {
      var v = Number(n) || 0
      return v >= 10000 ? (v / 10000).toFixed(1) + ' 万' : String(v)
    }

    function fmtWriteTime(ms) {
      var s = Math.max(0, Math.round((Number(ms) || 0) / 1000))
      var m = Math.floor(s / 60)
      return (m ? m + ':' + String(s % 60).padStart(2, '0') : s + 's')
    }

    function WriteInfoOverlay(props) {
      var hasProjection = Boolean(props && typeof props.useProjection === 'function')
      var selection = hasProjection ? props.useProjection('modelSelection') : null
      var current = selection && (selection.next || selection.lastUsed)
      // input.overlay 插槽在旧版 DSH 可能不注入 useProjection；网关只会为本地模型
      // 产生 write 状态，因此拿不到投影时按“本地”处理，避免功能直接消失。
      var isLocal = hasProjection ? Boolean(current && current.provider === 'local-llm') : true
      var st = React.useState(null)
      var status = st[0]
      var setStatus = st[1]
      var hostRef = React.useRef(null)
      var nodesRef = React.useRef(null)

      React.useEffect(function () {
        if (typeof document === 'undefined' || !document.createElement || !document.body) return
        var alive = true
        var host = document.createElement('div')
        host.className = 'dsl-write-info-host'
        host.style.cssText = 'width:100%;box-sizing:border-box;flex:none;padding:0 0 8px;'
        var root = document.createElement('div')
        root.style.cssText = 'border:1px solid rgba(77,107,254,.18);border-radius:10px;background:rgba(255,255,255,.78);padding:8px 11px;font-size:11.5px;line-height:1.45;color:#333;'
        var title = document.createElement('div')
        title.style.cssText = 'font-weight:600;color:#2f5bea;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;'
        var meta = document.createElement('div')
        meta.style.cssText = 'margin-top:2px;color:#777;font-size:11px;'
        var preview = document.createElement('pre')
        preview.style.cssText = 'margin:6px 0 0;max-height:64px;overflow:hidden;white-space:pre-wrap;word-break:break-all;font:11px/1.45 ui-monospace,Consolas,monospace;color:#555;background:rgba(128,128,128,.06);border-radius:6px;padding:5px 7px;'
        root.appendChild(title); root.appendChild(meta); root.appendChild(preview); host.appendChild(root)
        hostRef.current = host
        nodesRef.current = { root: root, title: title, meta: meta, preview: preview }
        placeMediaThinkHost(host, false)
        host.style.display = 'none'

        function load() {
          if (!isLocal || typeof fetch === 'undefined') return
          fetch(WRITE_STATUS_URL, { cache: 'no-store' })
            .then(function (r) { return r.json() })
            .then(function (j) { if (alive) setStatus(j || null) })
            .catch(function () { if (alive) setStatus(null) })
        }
        load()
        var pollTimer = setInterval(load, 1000)
        var keep = setInterval(function () { if (alive && host && !host.isConnected) placeMediaThinkHost(host, false) }, 900)
        return function () {
          alive = false
          clearInterval(pollTimer); clearInterval(keep)
          try { if (host && host.parentElement) host.parentElement.removeChild(host) } catch (e) {}
          hostRef.current = null
          nodesRef.current = null
        }
      }, [isLocal])

      React.useEffect(function () {
        var host = hostRef.current
        var nodes = nodesRef.current
        if (!host || !nodes) return
        var active = Boolean(isLocal && status && status.active)
        host.style.display = active ? 'block' : 'none'
        if (!active) return
        var path = String(status.filePath || '').trim() || '等待模型给出文件路径…'
        nodes.title.textContent = '正在编写：' + path
        nodes.meta.textContent = '已生成 ' + fmtWriteChars(status.contentChars || status.argChars) + ' 字符'
          + ' · ' + fmtWriteTime(status.elapsedMs)
          + (status.maxTokens ? ' · 单步上限 ' + status.maxTokens + ' token' : '')
        nodes.preview.textContent = String(status.preview || '').trim() || '正在等待内容…'
      }, [status, isLocal])

      return null
    }

    function ProcessFoldDock(props) {
      var selection = props && props.useProjection ? props.useProjection('modelSelection') : null
      var current = selection && (selection.next || selection.lastUsed)
      var isLocal = Boolean(current && current.provider === 'local-llm')
      var hasProcessState = React.useState(false)
      var hasProcess = hasProcessState[0]
      var setHasProcess = hasProcessState[1]
      var foldedState = React.useState(function () {
        try { return typeof sessionStorage !== 'undefined' && sessionStorage.getItem('dsl-process-folded') === '1' } catch (e) { return false }
      })
      var folded = foldedState[0]
      var setFolded = foldedState[1]
      var t = props && props.t ? props.t : function (k) {
        return k === 'processFoldExpand' ? '展开过程' : k === 'processFoldCollapse' ? '收起过程' : ''
      }

      React.useEffect(function () {
        if (typeof document === 'undefined' || !document.body || typeof MutationObserver === 'undefined') return
        function update() { setHasProcess(Boolean(processFoldNodes().length)) }
        update()
        var ob = new MutationObserver(update)
        try { ob.observe(document.body, { childList: true, subtree: true }) } catch (e) { return }
        return function () { try { ob.disconnect() } catch (e) {} }
      }, [])

      React.useEffect(function () {
        if (typeof document === 'undefined' || !document.documentElement) return
        try { document.documentElement.classList.toggle('dsl-process-folded', Boolean(isLocal && folded)) } catch (e) {}
        try {
          if (typeof sessionStorage !== 'undefined') sessionStorage.setItem('dsl-process-folded', folded ? '1' : '0')
        } catch (e) {}
        return function () {
          try { document.documentElement.classList.remove('dsl-process-folded') } catch (e) {}
        }
      }, [isLocal, folded])

      if (!isLocal || !hasProcess) return null
      return h('button', {
        type: 'button',
        className: 'dsl-process-fold',
        style: S.processFold,
        title: t('processFoldTitle'),
        'aria-pressed': folded ? 'true' : 'false',
        onClick: function () { setFolded(!folded) },
      }, h(Icon, { name: 'list', size: 13 }), h('span', null, folded ? t('processFoldExpand') : t('processFoldCollapse')))
    }

    function LocalContextSlider(props) {
      var selection = props.useProjection('modelSelection')
      var current = selection && (selection.next || selection.lastUsed)
      var isLocal = Boolean(current && current.provider === 'local-llm')
      var modelId = isLocal ? current.model : ''
      var snapState = React.useState(props.snap || null)
      var snap = snapState[0]
      var setSnap = snapState[1]
      var indexState = React.useState(-1)
      var index = indexState[0]
      var setIndex = indexState[1]
      var busyState = React.useState(false)
      var busy = busyState[0]
      var setBusy = busyState[1]
      var errState = React.useState('')
      var err = errState[0]
      var setErr = errState[1]
      var dragging = React.useRef(false)
      var pending = React.useRef(-1)

      React.useEffect(function () {
        if (!isLocal) return
        var alive = true
        function load() {
          return fetch(CONFIG_URL, { cache: 'no-store' })
            .then(function (r) { return r.json() })
            .then(function (j) { if (alive && j && j.ok !== false) setSnap(j) })
            .catch(function () {})
        }
        load()
        return function () { alive = false }
      }, [isLocal, modelId])

      React.useEffect(function () { setIndex(-1); setErr('') }, [modelId])

      var models = (snap && snap.models) || []
      var model = null
      for (var i = 0; i < models.length; i += 1) { if (models[i].modelId === modelId) { model = models[i]; break } }
      // SD-Turbo / SD1.5 等媒体模型也标着 provider=local-llm，但不在文本模型
      // 快照里，也没有“上下文窗口”这个概念；这里必须整块隐藏，不能把
      // local-media-image 当成文本模型去写 runtime.modelContexts。
      if (!isLocal || !model) return null
      var native = Number(model && model.contextLength) || 0
      var configured = Number(snap && snap.config && snap.config.runtime && snap.config.runtime.modelContexts && snap.config.runtime.modelContexts[modelId]) || 0
      var serverCtx = Number(snap && snap.server && snap.server.modelId === modelId && snap.server.ctx) || 0
      var presets = contextPresets(native, serverCtx)
      // 运行中的实际 n_ctx 优先于用户配置：R1 14B 配置 128K、CPU 回退实际只有 8K，
      // 如果这里先显示 128K，用户会看到数字来回跳。
      var activeValue = serverCtx || configured || presets[presets.length - 1].value
      var defaultIndex = 0
      var best = Infinity
      for (var k = 0; k < presets.length; k += 1) {
        var d = Math.abs(presets[k].value - activeValue)
        if (d < best) { best = d; defaultIndex = k }
      }
      var shown = index >= 0 && index < presets.length ? index : defaultIndex
      var preset = presets[shown]

      function applyAt(nextIndex) {
        if (busy || props.locked) return
        var next = presets[nextIndex]
        if (!next || next.value === activeValue) { setIndex(nextIndex); return }
        setIndex(nextIndex)
        setErr('')
        setBusy(true)
        request({ type: 'setContext', modelId: modelId, ctx: next.value })
          .then(function (j) {
            if (!j || j.ok === false) throw new Error((j && j.error) || '设置上下文失败')
            return fetch(CONFIG_URL, { cache: 'no-store' }).then(function (r) { return r.json() })
          })
          .then(function (j) { if (j && j.ok !== false) setSnap(j) })
          .catch(function (e) {
            setIndex(-1)
            setErr(e.message || String(e))
            if (props.reportFailure) props.reportFailure(e.message || String(e))
          })
          .finally(function () { setBusy(false) })
      }

      function pick(event) {
        var rect = event.currentTarget.getBoundingClientRect()
        var usable = Math.max(1, rect.width - 34)
        var ratio = (event.clientX - rect.left - 17) / usable
        ratio = Math.max(0, Math.min(1, ratio))
        var next = Math.round(ratio * (presets.length - 1))
        pending.current = next
        setIndex(next)
        return next
      }

      var inset = 17
      function stopPct(i) { return presets.length > 1 ? (i / (presets.length - 1)) * 100 : 100 }
      function stopLeft(i) {
        var p = stopPct(i)
        return 'calc(' + inset + 'px + ' + p + '% - ' + (2 * inset * p / 100) + 'px)'
      }
      var shownLeft = stopLeft(shown)
      var rowStyle = { padding: '3px 8px 8px', marginTop: 1, userSelect: 'none', minWidth: 0 }
      var titleStyle = { textAlign: 'center', fontSize: 12.5, lineHeight: '18px', fontWeight: 600, color: 'var(--dsw-alias-label-primary, #26364f)', margin: '1px 0 7px', letterSpacing: '0.01em', opacity: busy ? 0.6 : 1 }
      var trackStyle = { position: 'relative', boxSizing: 'border-box', width: '100%', height: 28, borderRadius: 999, background: 'linear-gradient(90deg, rgba(63,110,201,0.92) 0%, rgba(91,131,210,0.92) ' + shownLeft + ', rgba(226,232,242,0.95) ' + shownLeft + ', rgba(226,232,242,0.95) 100%)', boxShadow: 'inset 0 1px 2px rgba(20,40,80,.14)', cursor: busy || props.locked ? 'default' : 'pointer', outline: 'none', opacity: busy ? 0.75 : 1 }
      var thumbStyle = { position: 'absolute', left: shownLeft, top: '50%', width: 34, height: 34, borderRadius: '50%', background: '#fff', border: '1px solid rgba(25,45,85,.08)', boxShadow: '0 3px 9px rgba(28,48,88,.22)', transform: 'translate(-50%,-50%)', transition: busy ? 'none' : 'left .16s ease', pointerEvents: 'none' }
      return h('div', { style: rowStyle, 'data-local-context-slider': true },
        h('div', { style: titleStyle }, (preset.short + ' 上下文 · ' + preset.tone) + (busy ? ' · 应用中' : '')),
        h('div', {
          role: 'slider',
          tabIndex: busy || props.locked ? -1 : 0,
          'aria-label': '本地模型上下文长度',
          'aria-valuemin': 0,
          'aria-valuemax': presets.length - 1,
          'aria-valuenow': shown,
          'aria-valuetext': preset.short + ' 上下文',
          style: trackStyle,
          onPointerDown: function (e) {
            if (busy || props.locked) return
            e.preventDefault()
            try { e.currentTarget.setPointerCapture(e.pointerId) } catch (err) {}
            dragging.current = true
            pick(e)
          },
          onPointerMove: function (e) { if (dragging.current && !busy) pick(e) },
          onPointerUp: function (e) {
            if (!dragging.current) return
            dragging.current = false
            try { e.currentTarget.releasePointerCapture(e.pointerId) } catch (err) {}
            applyAt(pending.current)
          },
          onPointerCancel: function () { dragging.current = false },
          onKeyDown: function (e) {
            if (busy || props.locked) return
            if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') { e.preventDefault(); applyAt(Math.max(0, shown - 1)) }
            else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') { e.preventDefault(); applyAt(Math.min(presets.length - 1, shown + 1)) }
          },
        },
          presets.map(function (p, i) {
            return h('span', {
              key: p.value,
              'aria-hidden': true,
              style: { position: 'absolute', left: stopLeft(i), top: '50%', width: 8, height: 8, borderRadius: '50%', background: 'rgba(255,255,255,.55)', transform: 'translate(-50%,-50%)', pointerEvents: 'none' },
            })
          }),
          h('span', { style: thumbStyle })
        ),
        err ? h('div', { style: { marginTop: 5, fontSize: 11, lineHeight: '16px', color: '#d34a4e', textAlign: 'center' } }, err) : null,
        serverCtx && native && serverCtx !== native
          ? h('div', { style: { marginTop: 5, fontSize: 11, lineHeight: '16px', color: 'var(--dsw-alias-label-tertiary, #71809a)', textAlign: 'center' } },
            '模型上限 ' + shortCtx(native) + ' · 当前实际 ' + shortCtx(serverCtx))
          : null
      )
    }

    // ---------- 页面 ----------
    function Header(props) {
      var snap = props.snap
      var st = snap.runtime.server || {}
      var running = st.status === 'running'
      return h('div', { style: S.header },
        h('div', { style: S.mark }, h(Icon, { name: 'chip', size: 21 })),
        h('div', { style: { flex: '1 1 auto', minWidth: 0 } },
          h('h1', { style: S.title }, '本地模型'),
          h('div', { style: S.subtitle }, '把 AI 装进这台电脑：不必上传云端，聊天、读文档、生成图片和视频都在本机完成。'),
          h('div', { style: { marginTop: 7, display: 'flex', gap: 6, flexWrap: 'wrap' } },
            h(Pill, { color: running ? GOOD : st.status === 'starting' || st.status === 'loading' ? WARN : MUTED, bg: running ? tint(C.success,10) : 'transparent' },
              running ? '本地服务已运行' : st.status === 'starting' || st.status === 'loading' ? '正在启动模型' : '本地服务未启动'),
            h(Pill, null, snap.runtime.engine === 'diskinfer'
              ? '大模型硬盘模式'
              : snap.runtime.engine === 'stratum'
                ? 'Stratum 分层模式'
                : snap.runtime.installed ? '运行引擎 ' + (snap.runtime.version || snap.runtime.build || '已就绪') : '运行引擎未安装'),
            h(Pill, null, 'v' + versionText(snap.version))
          )
        )
      )
    }

    function Landing(props) {
      var snap = props.snap
      var go = props.go
      var run = props.run
      var st = snap.runtime.server || {}
      var models = snap.models || []
      var rec = snap.recommended
      var groups = [
        {
          label: '开始使用',
          items: [
            { id: 'model', icon: 'chip', title: '我的模型', desc: '已下载或导入 ' + models.length + ' 个 · ' + (st.status === 'running' ? '正在使用' : '暂未启动') },
            { id: 'download', icon: 'download', title: '下载模型', desc: rec ? '这台电脑推荐：' + rec.name : '挑一个适合这台电脑的模型' },
            { id: 'sources', icon: 'globe', title: '下载来源', desc: '当前：' + sourceLabel(snap.config.source) + ' · 失败会自动换源' },
            { id: 'generation', icon: 'sliders', title: '回答设置', desc: '对话长度 ' + (snap.config.runtime.ctx || 1048576) + ' · 思考 ' + (snap.config.harness.reasoningEffort || 'medium') + ' · ' + (snap.config.gateway.showThinking !== false ? '显示过程' : '直接回答') },
          ],
        },
        {
          label: '运行设置',
          items: [
            { id: 'performance', icon: 'speed', title: '速度与内存', desc: 'CPU/GPU · 线程 ' + (st.threads || '自动') + ' · 内存缓存 ' + (snap.config.runtime.kvCache || 'f16') + ' · ' + (snap.config.runtime.mmap === false ? '全部放内存' : '硬盘辅助') },
            { id: 'drivers', icon: 'download', title: '驱动设置', desc: 'Stratum · Magnitude · llama.cpp · sd.cpp · Tela · 按需下载 / 修复' },
            { id: 'server', icon: 'server', title: '本地服务', desc: st.status === 'running' ? (st.modelName || '正在运行') + ' · ' + (st.apiBase || '') : st.status === 'starting' || st.status === 'loading' ? '正在启动模型' : '启动或停止本地 AI 服务' },
            { id: 'api', icon: 'key', title: '手机/其他软件连接', desc: snap.apiService.running ? '已开启 · 端口 ' + snap.apiService.port + ' · 请求 ' + snap.apiService.requests : '让手机或其他软件调用这台电脑上的模型' },
            { id: 'harness', icon: 'plug', title: '接入 Harness', desc: harnessLine(snap.harness) + ' · 自动完成，不用填 Key' },
          ],
        },
        {
          label: '更多',
          items: [
            { id: 'media', icon: 'image', title: '媒体创作', desc: '本机或云端生成图片 / 视频 · 40 个玩法' },
            { id: 'mediaModels', icon: 'download', title: '生图 / 视频模型', desc: '下载 Wan 2.2、HunyuanVideo 1.5、Ming、SenseNova 等' },
            { id: 'lab', icon: 'sliders', title: '高级工具箱', desc: '测速 / 压缩 / 文档资料库 / 作品管理 / 诊断' },
            { id: 'privacy', icon: 'shield', title: '隐私与数据', desc: '数据占用 · 只读/离线 · 清理 · 备份 · 擦除' },
            { id: 'display', icon: 'info', title: '显示与无障碍', desc: '大字号 · 高对比 · 减少动画 · 键盘与 RTL' },
            { id: 'about', icon: 'info', title: '关于', desc: 'v' + versionText(snap.version) + ' · MIT · 本地优先' },
          ],
        },
      ]
      function row(item) {
        return h('button', {
          key: item.id, type: 'button', style: S.navRow,
          onClick: function () { go(item.id) },
          onMouseEnter: function (e) { e.currentTarget.style.background = tint(C.primary,6) },
          onMouseLeave: function (e) { e.currentTarget.style.background = 'transparent' },
        },
          h('span', { style: S.navIcon }, h(Icon, { name: item.icon, size: 18 })),
          h('span', { style: { flex: '1 1 auto', minWidth: 0 } },
            h('div', { style: S.navTitle }, item.title),
            h('div', { style: S.navDesc }, item.desc)
          ),
          h('span', { style: S.arrow }, '›')
        )
      }
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 14 } },
        h(Header, { snap: snap }),
        snap.config.lab && snap.config.lab.wizardDone !== true ? h('div', { style: { background: '#fff', border: '1px solid #dbe7f3', borderRadius: 12, padding: 12 } },
          h('div', { style: { fontWeight: 700, marginBottom: 4 } }, '第一次用？三步就能开始'),
          h('div', { style: S.hint }, '1. 下载一个适合这台电脑的模型　2. 点“启动”　3. 回到对话页选择“本地模型”。'),
          h('div', { style: Object.assign({}, S.row, { marginTop: 8 }) },
            h('button', { type: 'button', style: S.btnMain, onClick: function () { go('model') } }, '开始'),
            h('button', { type: 'button', style: S.btn, onClick: function () { go('download') } }, '先看推荐'),
            h('button', { type: 'button', style: S.btnGhost, onClick: function () { if (run) run({ action: 'labPatch', patch: { lab: { wizardDone: true } } }, '已隐藏向导').catch(function () {}) } }, '不再显示')
          )
        ) : null,
        rec ? h('div', { style: S.rec },
          h('div', { style: { flex: '1 1 260px' } },
            h('div', { style: { fontSize: 12, fontWeight: 650 } }, '这台电脑推荐：' + rec.name + ' · ' + rec.label),
            h('div', { style: S.hint }, rec.reason || '')
          ),
          h('button', { type: 'button', style: S.btnMain, onClick: function () { go('download') } }, '去下载')
        ) : null,
        h('div', { style: S.group },
          groups.map(function (g) {
            return h('div', { key: g.label, style: S.group },
              h('div', { style: S.groupLabel }, g.label),
              h('div', { style: S.groupCard }, g.items.map(function (it, i) {
                var el = row(it)
                if (i < g.items.length - 1) return el
                return React.cloneElement(el, { style: Object.assign({}, S.navRow, { borderBottom: 0 }) })
              }))
            )
          })
        ),
        h('div', { style: S.hint },
          '模型保存在：' + snap.config.modelsDir + ' · 剩余空间 ' + (snap.disk.freeGB == null ? '?' : snap.disk.freeGB) + 'GB',
          h('br', null),
          '聊天和生成都在本机完成；联网只用于下载模型和检查更新。'
        )
      )
    }

    function ModelLoadPage(props) {
      var snap = props.snap
      var run = props.run
      var go = props.go
      var models = snap.models || []
      var st = snap.runtime.server || {}
      var [importPath, setImportPath] = React.useState('')
      var [modelsDir, setModelsDir] = React.useState(snap.config.modelsDir || '')
      var [extraDir, setExtraDir] = React.useState('')
      var [defaultModel, setDefaultModel] = React.useState(snap.harness.defaultModel || (models[0] && models[0].modelId) || '')
      var [busyLocal, setBusyLocal] = React.useState(false)
      var [confirmModel, setConfirmModel] = React.useState(null)
      var autoStart = Boolean(snap.config.runtime.autoStart)

      React.useEffect(function () {
        setDefaultModel(snap.harness.defaultModel || (models[0] && models[0].modelId) || '')
      }, [snap.harness.defaultModel, models.length])

      function pick(kind) {
        run({ action: kind === 'file' ? 'pickFile' : 'pickDirectory' }).then(function (r) {
          if (r && r.path) setImportPath(r.path)
        }).catch(function () {})
      }
      function importNow() {
        if (!importPath.trim()) return run({ action: 'import', path: '' }).catch(function () {})
        setBusyLocal(true)
        run({ action: 'import', path: importPath.trim() }, '导入完成').then(function (r) {
          if (r && r.added) setImportPath('')
        }).catch(function () {}).finally(function () { setBusyLocal(false) })
      }
      function saveDir() {
        run({ action: 'patch', patch: { modelsDir: modelsDir } }, '模型目录已保存').catch(function () {})
      }
      function addExtra() {
        if (!extraDir.trim()) return
        var list = (snap.config.extraModelDirs || []).concat([extraDir.trim()])
        run({ action: 'patch', patch: { extraModelDirs: list } }, '已添加扫描目录').then(function () { setExtraDir('') }).catch(function () {})
      }
      function removeExtra(p) {
        var list = (snap.config.extraModelDirs || []).filter(function (x) { return x !== p })
        run({ action: 'patch', patch: { extraModelDirs: list } }, '已移除').catch(function () {})
      }
      function startModel(m) {
        run({ action: 'start', modelId: m.modelId }, '正在启动 ' + m.label).catch(function () {})
      }
      function removeModel(m) {
        setConfirmModel(m)
      }
      function doRemoveModel() {
        var m = confirmModel
        if (!m) return
        setConfirmModel(null)
        run({ action: m.imported ? 'removeImported' : 'remove', familyId: m.familyId, quantId: m.quantId, id: m.quantId, modelId: m.modelId }, '已删除').catch(function () {})
      }

      return h('div', null,
        h(SubHeader, { title: '我的模型', sub: '管理已经下载或导入到这台电脑上的模型。', onBack: function () { go('root') } }),
        h('div', { style: { display: 'flex', flexDirection: 'column', gap: 12 } },
          h(Card, { title: '已下载的模型（' + models.length + '）', sub: models.length ? '下载或导入后，会自动出现在 Harness 的模型列表里。' : '先下载一个模型，或导入已有的模型文件。' },
            models.length ? models.map(function (m) {
              var running = st.status === 'running' && st.modelPath && m.firstGguf && st.modelPath.toLowerCase() === m.firstGguf.toLowerCase()
              return h('div', { key: m.modelId, style: S.modelRow },
                h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
                  h('div', { style: { fontSize: 13, fontWeight: 640, flex: '1 1 200px', minWidth: 0 } }, m.familyName + ' · ' + m.label),
                  running ? h(Badge, { color: GOOD, bg: tint(C.success,12) }, '运行中') : null,
                  m.imported ? h(Badge, null, '导入') : h(Badge, null, '已下载'),
                  h(Badge, null, fmtSize(m.gb)),
                  m.files > 1 ? h(Badge, null, m.files + ' 个分片') : null
                ),
                m.capabilities ? h('div', { style: S.hint },
                  '能做什么：' + (m.capabilities.supportsTools ? '工具调用' : '纯文本对话') +
                  (m.capabilities.source === 'probe' ? '（实测）' : m.capabilities.source === 'heuristic' ? '（推测）' : '') +
                  ' · ' + (m.capabilities.supportsReasoning ? '会思考' : '直接回答') +
                  ' · 可记住 ' + (running && m.context && m.context.label
                    ? m.context.label
                    : '约 ' + Math.round((m.capabilities.contextLength || 0) / 1024) + 'K（未启动，仅为模型标称）') +
                  ' · ' + (m.capabilities.quant || '未知压缩档') +
                  (m.capabilities.supportsVision ? ' · 支持看图（当前仅文本）' : '')
                ) : null,
                h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
                  running
                    ? h('button', { type: 'button', style: S.btn, onClick: function () { run({ action: 'stop' }, '已停止') } }, h(Icon, { name: 'stop', size: 13 }), ' 停止')
                    : h('button', { type: 'button', style: S.btnMain, onClick: function () { startModel(m) } }, h(Icon, { name: 'play', size: 13 }), ' 启动'),
                  h('button', { type: 'button', style: S.btn, onClick: function () { run({ action: 'setDefault', modelId: m.modelId, reasoningEffort: snap.config.harness.reasoningEffort || 'medium' }, '已设为默认模型').catch(function () {}) } }, '设为默认'),
                  h('button', { type: 'button', style: S.btn, onClick: function () { run({ action: 'openFolder', path: m.dir }, '已打开目录').catch(function () {}) } }, h(Icon, { name: 'open', size: 13 }), ' 目录'),
                  h('button', { type: 'button', style: S.btnDanger, onClick: function () { removeModel(m) } }, h(Icon, { name: 'trash', size: 13 }), ' 删除')
                )
              )
            }) : h('div', { style: S.hint }, '这里还没有模型。点下方“下载模型”或“导入模型文件”。')
          ),
          h('div', { style: S.row },
            h('button', { type: 'button', style: S.btnMain, onClick: function () { go('download') } }, h(Icon, { name: 'download', size: 14 }), ' 下载模型'),
            h('button', { type: 'button', style: S.btn, onClick: function () { go('importFile') } }, h(Icon, { name: 'plus', size: 14 }), ' 导入模型文件'),
            h('button', { type: 'button', style: S.btn, onClick: function () { go('importFolder') } }, h(Icon, { name: 'folder', size: 14 }), ' 导入文件夹')
          ),
          h(Card, { title: '模型保存位置', sub: '下载的模型默认放在这里；也可以给每个模型指定其他文件夹。导入的模型不会被复制。' },
            h('div', { style: S.row },
              h('input', { style: S.input, value: modelsDir, onChange: function (e) { setModelsDir(e.target.value) }, placeholder: '例如 D:\\llama-models' }),
              h('button', { type: 'button', style: S.btn, onClick: function () {
                run({ action: 'pickDirectory' }).then(function (r) { if (r && r.path) setModelsDir(r.path) }).catch(function () {})
              } }, '选择…'),
              h('button', { type: 'button', style: S.btnMain, onClick: saveDir }, '保存')
            ),
            h('div', { style: S.hint }, '剩余空间：' + (snap.disk.freeGB == null ? '未知' : snap.disk.freeGB + ' GB') + '；改完后新下载会放到新位置，旧模型仍按原路径查找。'),
            h('div', { style: S.divider }),
            h('div', { style: S.hint }, '额外查找位置（已有模型放在别处时加进来）：'),
            (snap.config.extraModelDirs || []).map(function (p) {
              return h('div', { key: p, style: S.row }, h('span', { style: { flex: '1 1 200px', fontFamily: 'ui-monospace,monospace', fontSize: 11.5 } }, p),
                h('button', { type: 'button', style: S.btnGhost, onClick: function () { removeExtra(p) } }, '移除'))
            }),
            h('div', { style: S.row },
              h('input', { style: S.input, value: extraDir, onChange: function (e) { setExtraDir(e.target.value) }, placeholder: '另一个模型根目录' }),
              h('button', { type: 'button', style: S.btn, onClick: function () {
                run({ action: 'pickDirectory' }).then(function (r) { if (r && r.path) setExtraDir(r.path) }).catch(function () {})
              } }, '选择…'),
              h('button', { type: 'button', style: S.btn, onClick: addExtra }, '添加')
            )
          ),
          h(Card, { title: '启动设置', sub: '这些选项在启动本地 AI 服务时生效。' },
            h('div', { style: Object.assign({}, S.row, { justifyContent: 'space-between' }) },
              h('div', null, h('div', { style: { fontSize: 12.5, fontWeight: 620 } }, '打开 Harness 时自动启动上次的模型'), h('div', { style: S.hint }, '下次打开就能直接对话，第一句会快一些。')),
              h(Toggle, { on: autoStart, onChange: function (v) { run({ action: 'patch', patch: { runtime: { autoStart: v } } }, v ? '已开启预加载' : '已关闭预加载').catch(function () {}) } })
            ),
            h('div', { style: S.divider }),
            h(Field, { label: '默认模型' },
              h('select', { style: Object.assign({}, S.select, { flex: '1 1 220px' }), value: defaultModel, onChange: function (e) { setDefaultModel(e.target.value) } },
                h('option', { value: '' }, '（不设置）'),
                models.map(function (m) { return h('option', { key: m.modelId, value: m.modelId }, m.familyName + ' · ' + m.label) })
              ),
              h('button', { type: 'button', style: S.btnMain, disabled: !defaultModel, onClick: function () {
                run({ action: 'setDefault', modelId: defaultModel, reasoningEffort: snap.config.harness.reasoningEffort || 'medium' }, '已设为 Harness 默认模型').catch(function () {})
              } }, '设为默认')
            ),
            h('div', { style: S.row },
              h('button', { type: 'button', style: S.btn, onClick: function () {
                var m = models.filter(function (x) { return x.modelId === (st.modelId || defaultModel) })[0] || models[0]
                if (!m) return run({ action: 'snapshot' }).catch(function () {})
                run({ action: 'restart', modelId: m.modelId }, '已重新加载 ' + m.label).catch(function () {})
              } }, h(Icon, { name: 'refresh', size: 13 }), ' 重启当前模型'),
              h('button', { type: 'button', style: S.btn, onClick: function () { run({ action: 'harnessSync', force: true }, '已同步到 Harness').catch(function () {}) } }, '重新同步到 Harness')
            )
          )
        ),
        confirmModel ? h('div', { role: 'dialog', 'aria-modal': 'true', style: { position: 'fixed', inset: 0, background: C.overlay, zIndex: 60, display: 'flex', alignItems: 'center', justifyContent: 'center' } },
          h('div', { style: { width: 'min(420px, 92vw)', background: '#fff', borderRadius: 14, padding: 18, boxShadow: '0 20px 60px rgba(0,0,0,0.24)' } },
            h('div', { style: { fontWeight: 700, fontSize: 14, marginBottom: 8 } }, confirmModel.imported ? '移除导入记录？' : '删除模型文件？'),
            h('div', { style: S.hint }, confirmModel.familyName + ' · ' + confirmModel.label + (confirmModel.imported ? '：只移除导入记录，不删原文件。' : '：会从磁盘删掉这个压缩档，不可撤销。')),
            h('div', { style: Object.assign({}, S.row, { justifyContent: 'flex-end', marginTop: 14 }) },
              h('button', { type: 'button', style: S.btn, onClick: function () { setConfirmModel(null) }, autoFocus: true }, '取消'),
              h('button', { type: 'button', style: Object.assign({}, S.btnMain, { background: C.danger }), onClick: doRemoveModel }, confirmModel.imported ? '移除' : '删除')
            )
          )
        ) : null
      )
    }

    function ImportPage(props) {
      var snap = props.snap
      var run = props.run
      var go = props.go
      var mode = props.mode || 'file'
      var [path, setPath] = React.useState('')
      var [busy, setBusy] = React.useState(false)
      var [result, setResult] = React.useState(null)
      function pick() {
        run({ action: mode === 'file' ? 'pickFile' : 'pickDirectory' }).then(function (r) { if (r && r.path) setPath(r.path) }).catch(function () {})
      }
      function doImport() {
        if (!path.trim()) return run({ action: 'import', path: '' }).catch(function () {})
        setBusy(true)
        run({ action: 'import', path: path.trim() }, '导入完成').then(function (r) { setResult(r) }).catch(function () {}).finally(function () { setBusy(false) })
      }
      return h('div', null,
        h(SubHeader, { title: mode === 'file' ? '导入模型文件' : '导入模型文件夹', sub: '直接使用电脑上已有的模型，不会复制，也不额外占空间。', onBack: function () { go('model') } }),
        h('div', { style: { display: 'flex', flexDirection: 'column', gap: 12 } },
          h(Card, { title: mode === 'file' ? '选择模型文件（.gguf）' : '选择存放模型的文件夹',
            sub: mode === 'file' ? '如果是分成多个文件的大模型，选编号 00001 的那个。' : '文件夹里的模型会分别列出，视觉附件会自动识别。' },
            h('div', { style: S.row },
              h('input', { style: S.input, value: path, onChange: function (e) { setPath(e.target.value) }, placeholder: mode === 'file' ? 'C:\\Users\\...\\model.gguf' : 'D:\\models\\Qwen3.5-9B' }),
              h('button', { type: 'button', style: S.btn, onClick: pick }, '浏览…')
            ),
            h('div', { style: S.row },
              h('button', { type: 'button', style: S.btnMain, disabled: busy, onClick: doImport }, '开始导入'),
              h('button', { type: 'button', style: S.btn, onClick: function () { go('model') } }, '返回模型列表')
            ),
            result && result.added ? h('div', { style: S.hint },
              '已导入：' + result.added.map(function (x) { return x.name + '（' + fmtSize(x.gb) + '）' }).join('、')
            ) : null
          ),
          h(Card, { title: '导入之后', sub: '' },
            h('div', { style: S.hint },
              '模型会出现在「我的模型」列表里，可以直接启动；',
              '也会自动出现在 Harness 的模型下拉中，不需要填写 API Key。'
            )
          )
        )
      )
    }

    function MediaModelsPanel(props) {
      var snap = props.snap
      var run = props.run
      var media = snap.media || {}
      var families = media.families || []
      var jobs = media.jobs || []
      var engine = media.engine || {}
      var runtime = engine.runtime || {}
      var [source, setSource] = React.useState(snap.config.source || 'auto')
      var [dir, setDir] = React.useState(media.modelsDir || '')
      var [openVendors, setOpenVendors] = React.useState({})
      var [openFamily, setOpenFamily] = React.useState('')
      var [busy, setBusy] = React.useState(false)
      var jobMap = {}
      jobs.forEach(function (j) { jobMap[j.familyId] = j })
      var groups = []
      var groupIndex = {}
      families.forEach(function (f) {
        var key = f.vendor + '/' + f.kind
        if (!groupIndex[key]) { groupIndex[key] = { key: key, vendor: f.vendor, kind: f.kind, items: [] }; groups.push(groupIndex[key]) }
        groupIndex[key].items.push(f)
      })
      var running = null
      for (var i = 0; i < jobs.length; i += 1) {
        if (jobs[i].status === 'running' || jobs[i].status === 'resolving') { running = jobs[i]; break }
      }
      function toggle(key) {
        setOpenVendors(function (old) { return Object.assign({}, old, { [key]: !old[key] }) })
      }
      function saveDir() {
        setBusy(true)
        run({ action: 'patch', patch: { media: { modelsDir: dir.trim() } } }, '媒体模型目录已保存').catch(function () {}).finally(function () { setBusy(false) })
      }
      function vendorName(g) {
        return vendorInfo(g.vendor).name + ' · ' + (g.kind === 'video' ? '视频模型' : '生图模型')
      }
      return h(Card, {
        title: '本地生图 / 视频模型',
        sub: '视频模型也在这一页下载；下载后可在 Harness 模型下拉直接选择。',
        extra: h(Badge, { color: runtime.installed ? GOOD : WARN, bg: runtime.installed ? tint(C.success,10) : tint(C.warning,10) }, runtime.installed ? '引擎就绪' : '引擎待准备'),
      },
        h('div', { style: S.row },
          h(Field, { label: '下载源', style: { flex: '1 1 220px' } },
            h('select', { style: S.select, value: source, onChange: function (e) { setSource(e.target.value) } },
              (snap.mediaSources || snap.sources || []).map(function (s) { return h('option', { key: s.id, value: s.id }, s.label) })
            )
          ),
          h(Field, { label: '保存到', style: { flex: '2 1 320px' } },
            h('input', { style: S.input, value: dir, onChange: function (e) { setDir(e.target.value) }, placeholder: '留空：插件数据目录/media/models' }),
            h('div', { style: { display: 'flex', gap: 6, marginTop: 6 } },
              h('button', { type: 'button', style: S.btn, onClick: function () { run({ action: 'pickDirectory' }).then(function (r) { if (r && r.path) setDir(r.path) }).catch(function () {}) } }, '选择…'),
              h('button', { type: 'button', style: S.btnMain, disabled: busy, onClick: saveDir }, busy ? '保存中…' : '保存'),
              h('button', { type: 'button', style: S.btn, onClick: function () { run({ action: 'mediaOpenFolder' }, '已打开媒体目录').catch(function () {}) } }, '打开目录')
            )
          )
        ),
        h('div', { style: S.hint }, '生图 ' + families.filter(function (f) { return f.kind === 'image' }).length + ' 个 · 视频 ' + families.filter(function (f) { return f.kind === 'video' }).length + ' 个 · 已下载 ' + (media.installed || 0) + ' 个 · 占用 ' + fmtSize(media.downloadedGB || 0) + (running ? ' · 正在下载 ' + running.name + ' ' + pctText(running.percent) : '')),
        runtime.error ? h('div', { style: Object.assign({}, S.hint, { marginTop: 8, color: BAD }) }, runtime.error) : null,
        h('div', { style: { display: 'flex', flexDirection: 'column', gap: 12, marginTop: 12 } },
          groups.map(function (g) {
            var open = Boolean(openVendors[g.key])
            return h('div', { key: g.key, style: { display: 'flex', flexDirection: 'column', gap: 8 } },
              h('div', { style: Object.assign({}, S.vendorHead, { cursor: 'pointer' }), role: 'button', tabIndex: 0, onClick: function () { toggle(g.key) }, onKeyDown: function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(g.key) } }, 'aria-expanded': open ? 'true' : 'false' },
                vendorAvatar(g.vendor),
                h('div', { style: { flex: '1 1 auto', minWidth: 0 } },
                  h('div', { style: { fontSize: 12.5, fontWeight: 700 } }, vendorName(g)),
                  h('div', { style: S.hint }, g.items.length + ' 个' + (g.kind === 'video' ? '视频模型' : '生图模型') + ' · 点击展开')
                ),
                h('span', { style: S.vendorCount }, g.items.length + ' 个'),
                h('span', { style: Object.assign({}, S.arrow, { transform: open ? 'rotate(90deg)' : 'rotate(0deg)', transition: 'transform .15s ease' }) }, '›')
              ),
              open ? g.items.map(function (f) {
                var job = jobMap[f.id]
                var isOpen = openFamily === f.id
                return h('div', { key: f.id, style: S.accordion },
                  h('div', { style: S.familyHead, onClick: function () { setOpenFamily(isOpen ? '' : f.id) } },
                    h('div', { style: { flex: '1 1 auto', minWidth: 0 } },
                      h('div', { style: { fontSize: 13, fontWeight: 650, display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' } },
                        f.name,
                        h(MediaKindBadge, { f: f }),
                        f.runnable === false ? h(Badge, { color: WARN, bg: tint(C.warning,10) }, '仅下载归档') : null,
                        f.distilled ? h(Badge, { color: WARN, bg: tint(C.warning,10) }, '蒸馏 / 压缩版') : null,
                        f.installed ? h(Badge, { color: GOOD, bg: tint(C.success,10) }, '已下载') : null
                      ),
                      h('div', { style: S.hint }, f.params + ' · ' + f.mode + ' · ' + fmtSize(f.totalGB) + ' · 显存 ' + (f.minVramGB || '?') + 'GB 起' + (job ? ' · ' + job.status + ' ' + pctText(job.percent) : ''))
                    ),
                    h('span', { style: Object.assign({}, S.arrow, { transform: isOpen ? 'rotate(90deg)' : 'rotate(0deg)', transition: 'transform .15s ease' }) }, '›')
                  ),
                  isOpen ? h('div', { style: { padding: '0 12px 10px' } },
                    h('div', { style: S.hint }, f.note || ''),
                    h('div', { style: S.hint }, '保存位置：' + (f.dir || (media.modelsDir || '') + '\\' + f.id)),
                    h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap', margin: '8px 0' } },
                      (f.tags || []).map(function (t) { return h(Badge, { key: t }, t) }),
                      h(Badge, null, f.license || '见仓库')
                    ),
                    f.components.map(function (c) {
                      return h('div', { key: c.repo + c.path, style: { display: 'flex', gap: 8, alignItems: 'center', padding: '5px 0', borderBottom: '1px solid ' + LINE_SOFT, flexWrap: 'wrap' } },
                        h('span', { style: { fontSize: 11.5, fontWeight: 600 } }, c.path.split('/').pop()),
                        h('span', { style: S.hint }, fmtSize(c.gb) + (c.label ? ' · ' + c.label : '')),
                        c.optional ? h(Badge, { color: MUTED }, '可选') : null
                      )
                    }),
                    h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 8 } },
                      f.installed
                        ? h(Badge, { color: GOOD, bg: tint(C.success,10) }, '已保存到本地媒体目录')
                        : job && (job.status === 'running' || job.status === 'resolving')
                          ? h('span', { style: { display: 'inline-flex', gap: 8, alignItems: 'center', flex: '1 1 320px' } },
                            h('span', { style: S.hint }, pctText(job.percent) + ' · ' + fmtBytes(job.doneBytes) + ' / ' + fmtBytes(job.totalBytes) + ' · ' + fmtSpeed(job.bytesPerSec)),
                            h('button', { type: 'button', style: S.btnDanger, onClick: function () { run({ action: 'mediaCancel', familyId: f.id }, '已取消媒体下载').catch(function () {}) } }, '取消')
                          )
                          : h('button', { type: 'button', style: S.btnMain, disabled: busy, onClick: function () { setBusy(true); run({ action: 'mediaDownload', familyId: f.id, source: source }, '已开始下载 ' + f.name).catch(function () {}).finally(function () { setBusy(false) }) } }, h(Icon, { name: 'download', size: 12 }), ' 下载模型'),
                      job ? h('button', { type: 'button', style: S.btnGhost, onClick: function () { if (job.status === 'running' || job.status === 'resolving') return; run({ action: 'mediaRemoveRecord', familyId: f.id }, '已删除媒体下载记录').catch(function () {}) } }, '删除记录') : null
                    )
                  ) : null
                )
              }) : null
            )
          }),
          jobs.length ? h('div', { style: { borderTop: '1px solid ' + LINE_SOFT, paddingTop: 10 } },
            h('div', { style: { display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'center' } },
              h('div', { style: { fontSize: 12, fontWeight: 650 } }, '媒体下载记录'),
              h('button', { type: 'button', style: S.btnGhost, onClick: function () { run({ action: 'mediaClearRecords' }, '已清空媒体记录').catch(function () {}) } }, '清空记录')
            ),
            jobs.slice().reverse().slice(0, 8).map(function (j) {
              return h('div', { key: j.id || j.familyId, style: { padding: '5px 0', borderBottom: '1px solid ' + LINE_SOFT } },
                h('div', { style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' } },
                  h('span', { style: { fontSize: 11.5, fontWeight: 600 } }, j.name),
                  h(Badge, { color: j.status === 'done' ? GOOD : j.status === 'error' ? BAD : j.status === 'running' ? BRAND : WARN }, j.status === 'done' ? '已完成' : j.status === 'error' ? '失败' : j.status === 'running' ? '下载中' : '已中断'),
                  h('span', { style: S.hint }, pctText(j.percent) + ' · ' + fmtBytes(j.doneBytes) + ' / ' + fmtBytes(j.totalBytes))
                ),
                j.status === 'running' ? h(Bar, { percent: j.percent }) : null,
                j.error ? h('div', { style: { color: BAD, fontSize: 11.5 } }, j.error) : null
              )
            })
          ) : null
        )
      )
    }

    function MediaModelsPage(props) {
      return h('div', null,
        h(SubHeader, { title: '生图 / 视频模型', sub: '视频模型也在这里下载；下载后可在 Harness 模型下拉直接选择。', onBack: function () { props.go('root') } }),
        h(MediaModelsPanel, props)
      )
    }

    function DownloadPage(props) {
      var snap = props.snap
      var run = props.run
      var go = props.go
      var families = snap.families || []
      var rec = snap.recommended
      var [search, setSearch] = React.useState('')
      var [expanded, setExpanded] = React.useState('')
      var [openVendors, setOpenVendors] = React.useState({ Qwen: true })
      var [vendorFilter, setVendorFilter] = React.useState('')
      var [onlyFit, setOnlyFit] = React.useState(false)
      var [sortBy, setSortBy] = React.useState('vendor')
      var [source, setSource] = React.useState(snap.config.source || 'auto')
      var [dir, setDir] = React.useState(snap.config.download && snap.config.download.dir || '')
      var [busy, setBusy] = React.useState(false)
      var [customRepo, setCustomRepo] = React.useState('')
      var [customQuant, setCustomQuant] = React.useState('')
      var [customGb, setCustomGb] = React.useState('')
      var [cleanupPlan, setCleanupPlan] = React.useState(null)
      var jobs = snap.jobs || []
      var vendorCounts = {}
      families.forEach(function (f) {
        var vi = vendorInfo(f.vendor)
        vendorCounts[vi.key] = (vendorCounts[vi.key] || 0) + 1
      })
      var vendorFilters = Object.keys(vendorCounts).sort(function (a, b) {
        var ra = VENDOR_ORDER.indexOf(a), rb = VENDOR_ORDER.indexOf(b)
        return (ra < 0 ? 99 : ra) - (rb < 0 ? 99 : rb) || a.localeCompare(b)
      })
      function familyBestGb(f) {
        var sizes = (f.quants || []).map(function (q) { return Number(q.gb) || 0 }).filter(Boolean)
        return sizes.length ? Math.min.apply(null, sizes) : 99999
      }
      function familyCanRun(f) {
        return (f.quants || []).some(function (q) { return q.fit === 'gpu' || q.fit === 'ram' })
      }
      var filtered = families.filter(function (f) {
        var q = search.trim().toLowerCase()
        var vi = vendorInfo(f.vendor)
        if (vendorFilter && vi.key !== vendorFilter) return false
        if (onlyFit && !familyCanRun(f)) return false
        if (!q) return true
        return (f.name + ' ' + f.vendor + ' ' + f.params + ' ' + f.tag).toLowerCase().indexOf(q) >= 0
      })
      if (sortBy === 'size') filtered = filtered.slice().sort(function (a, b) { return familyBestGb(a) - familyBestGb(b) })
      else if (sortBy === 'name') filtered = filtered.slice().sort(function (a, b) { return String(a.name).localeCompare(String(b.name)) })
      var familyGroups = batchGroups(filtered)
      var totalQuants = families.reduce(function (n, f) { return n + (f.quants || []).length }, 0)
      var runnableFamilies = families.filter(familyCanRun).length
      var jobMap = {}
      jobs.forEach(function (j) { jobMap[j.familyId + '/' + j.quantId] = j })
      var query = search.trim()
      function vendorOpen(key) {
        if (query) return true
        return Boolean(openVendors[key])
      }
      function toggleVendor(key) {
        setOpenVendors(function (old) { return Object.assign({}, old, { [key]: !old[key] }) })
        if (expanded) setExpanded('')
      }
      function allVendors(open) {
        var next = {}
        if (open) familyGroups.forEach(function (g) { next[g.key] = true })
        setOpenVendors(next)
        setExpanded('')
      }
      function pickVendor(key) {
        setVendorFilter(key)
        setOpenVendors(key ? (function () { var o = {}; o[key] = true; return o })() : { Qwen: true })
        setExpanded('')
      }
      function resetFilters() {
        setSearch('')
        setVendorFilter('')
        setOnlyFit(false)
        setSortBy('vendor')
        setOpenVendors({ Qwen: true })
        setExpanded('')
      }
      function doDownload(f, q) {
        run({ action: 'download', familyId: f.id, quantId: q.id, source: source, dir: dir.trim() || undefined }, '已加入下载队列').catch(function () {})
      }
      function refresh() {
        setBusy(true)
        run({ action: 'refreshCatalog', force: true }, '模型列表已更新').catch(function () {}).finally(function () { setBusy(false) })
      }
      function saveText(name, text, type) {
        try {
          var blob = new Blob([text], { type: type || 'text/plain;charset=utf-8' })
          var a = document.createElement('a')
          a.href = URL.createObjectURL(blob)
          a.download = name
          document.body.appendChild(a)
          a.click()
          setTimeout(function () { URL.revokeObjectURL(a.href); a.remove() }, 1000)
        } catch (e) { props.toast({ msg: '导出失败：' + e.message, bad: true }) }
      }
      function exportModels(kind) {
        run({ action: 'exportModels' }).then(function (r) {
          // run 已在成功时刷新快照，返回值仍带 csv/json。
          if (kind === 'csv') saveText('本地模型清单.csv', r.csv, 'text/csv;charset=utf-8')
          else saveText('本地模型清单.json', r.json, 'application/json')
          props.toast({ msg: '已导出 ' + (r.count || 0) + ' 个模型' })
        }).catch(function () {})
      }
      function loadCleanupPlan() {
        run({ action: 'cleanupPlan' }).then(function (r) { setCleanupPlan(r); props.toast({ msg: '可释放约 ' + fmtSize(r.freeableGB || 0) }) }).catch(function () {})
      }
      function addCustom() {
        if (!customRepo.trim()) return run({ action: 'addCustom', repo: ' ' }).catch(function () {})
        run({ action: 'addCustom', repo: customRepo.trim(), quant: customQuant.trim(), match: customQuant.trim(), gb: Number(customGb) || 0, name: customRepo.split('/').pop() }, '已添加自定义仓库').then(function () {
          setCustomRepo(''); setCustomQuant(''); setCustomGb('')
        }).catch(function () {})
      }

      return h('div', null,
        h(SubHeader, { title: '下载模型', sub: '挑一个适合这台电脑的模型；下载慢会自动换源，断了可以续传。', onBack: function () { go('root') } }),
        h('div', { style: { display: 'flex', flexDirection: 'column', gap: 12 } },
          h(Card, { title: '下载设置', sub: '下载源会按顺序自动尝试；保存位置留空就放到默认模型文件夹。' },
            h('div', { style: S.row },
              h(Field, { label: '从哪里下载', style: { flex: '1 1 210px' } },
                h('select', { style: S.select, value: source, onChange: function (e) { setSource(e.target.value) } },
                  (snap.sources || []).map(function (s) { return h('option', { key: s.id, value: s.id }, s.label) })
                )
              ),
              h(Field, { label: '保存到', style: { flex: '2 1 280px' } },
                h('input', { style: S.input, value: dir, onChange: function (e) { setDir(e.target.value) }, placeholder: snap.config.modelsDir }),
                h('button', { type: 'button', style: S.btn, onClick: function () {
                  run({ action: 'pickDirectory' }).then(function (r) { if (r && r.path) setDir(r.path) }).catch(function () {})
                } }, '选择…')
              )
            ),
            h('div', { style: Object.assign({}, S.row, { justifyContent: 'space-between' }) },
              h('div', { style: S.hint }, '模型列表：' + (snap.catalog.updatedAt ? '更新于 ' + snap.catalog.updatedAt.slice(0, 16).replace('T', ' ') : '内置推荐列表') + ' · 在线新增 ' + (snap.catalog.discoveredCount || 0) + ' 个系列 · 每 24 小时自动检查一次'),
              h('button', { type: 'button', style: S.btn, disabled: busy, onClick: refresh }, busy ? '检查中…' : '检查有没有新模型')
            ),
            h('div', { style: S.statStrip },
              h(Badge, { color: BRAND, bg: tint(C.primary, 10) }, families.length + ' 个系列'),
              h(Badge, { color: SUB, bg: SURFACE_1 }, vendorFilters.length + ' 个厂商'),
              h(Badge, { color: SUB, bg: SURFACE_1 }, totalQuants + ' 个压缩档'),
              h(Badge, { color: GOOD, bg: tint(C.success, 10) }, runnableFamilies + ' 个本机可跑')
            ),
            h('div', { style: S.row },
              h('input', { style: S.input, value: search, onChange: function (e) { setSearch(e.target.value) }, placeholder: '搜索模型、厂商或大小，例如 GPT-OSS、Gemma、Qwen3.5、1B' }),
              h('span', { style: S.hint }, filtered.length + ' / ' + families.length),
              h('select', { style: Object.assign({}, S.select, { flex: '0 1 138px', minWidth: 118 }), value: sortBy, onChange: function (e) { setSortBy(e.target.value) }, 'aria-label': '模型排序' },
                h('option', { value: 'vendor' }, '按厂商'),
                h('option', { value: 'size' }, '按体积从小到大'),
                h('option', { value: 'name' }, '按名称')
              )
            ),
            h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' } },
              h('span', { style: Object.assign({}, S.hint, { marginRight: 1 }) }, '厂商'),
              h('button', { type: 'button', 'aria-pressed': !vendorFilter, style: Object.assign({}, S.vendorChip, !vendorFilter ? S.vendorChipOn : null), onClick: function () { pickVendor('') } }, '全部 ', h('b', null, families.length)),
              vendorFilters.map(function (key) {
                var vi = vendorInfo(key)
                var active = vendorFilter === key
                return h('button', { key: key, type: 'button', 'aria-pressed': active, style: Object.assign({}, S.vendorChip, active ? S.vendorChipOn : null), onClick: function () { pickVendor(active ? '' : key) } },
                  h('span', { style: Object.assign({}, S.vendorDot, { background: active ? BRAND : TEAL }) }),
                  vi.name.replace(/ · .*/, ''),
                  (key === 'OpenAI' || key === 'Google') ? h('span', { style: { fontSize: 8.5, fontWeight: 750, letterSpacing: '.03em', color: BRAND, background: tint(C.primary, 12), borderRadius: 4, padding: '1px 3px' } }, 'NEW') : null,
                  h('span', { style: { opacity: .62, fontWeight: 500 } }, vendorCounts[key])
                )
              })
            ),
            h('div', { style: S.row },
              h('button', { type: 'button', 'aria-pressed': onlyFit, style: Object.assign({}, S.vendorChip, onlyFit ? S.vendorChipOn : null), onClick: function () { setOnlyFit(!onlyFit) } },
                h('span', { style: Object.assign({}, S.vendorDot, { background: onlyFit ? BRAND : GOOD }) }),
                '只看本机能跑'
              ),
              h('button', { type: 'button', style: S.btnGhost, onClick: function () { allVendors(true) } }, '全部展开'),
              h('button', { type: 'button', style: S.btnGhost, onClick: function () { allVendors(false) } }, '全部收起'),
              (search || vendorFilter || onlyFit) ? h('button', { type: 'button', style: S.btnGhost, onClick: resetFilters }, '重置筛选') : null
            )
          ),
          h(Card, { title: '模型库维护', sub: '导出清单、按 LRU 生成清理计划；收藏和正在使用的模型不会被清理。' },
            h('div', { style: S.row },
              h('button', { type: 'button', style: S.btn, onClick: function () { exportModels('csv') } }, '导出 CSV'),
              h('button', { type: 'button', style: S.btn, onClick: function () { exportModels('json') } }, '导出 JSON'),
              h('button', { type: 'button', style: S.btn, onClick: loadCleanupPlan }, '生成清理计划')
            ),
            cleanupPlan ? h('div', { style: S.group },
              h('div', { style: S.hint }, '可释放约 ' + fmtSize(cleanupPlan.freeableGB || 0) + ' · 共 ' + (cleanupPlan.items || []).length + ' 个候选（按最久未使用排序）'),
              (cleanupPlan.items || []).slice(0, 8).map(function (it) {
                return h('div', { key: it.modelId, style: Object.assign({}, S.row, { justifyContent: 'space-between' }) },
                  h('span', { style: S.hint }, it.name + ' ' + it.quant + ' · ' + fmtSize(it.bytes / 1073741824) + (it.lastUsedAt ? ' · 最后使用 ' + new Date(it.lastUsedAt).toLocaleDateString() : ' · 从未使用')),
                  h('button', { type: 'button', style: S.btnDanger, onClick: function () {
                    if (!window.confirm('删除 ' + it.name + ' ' + it.quant + '？此操作不可撤销。')) return
                    run({ action: 'cleanupApply', modelIds: [it.modelId] }, '已清理').then(loadCleanupPlan).catch(function () {})
                  } }, '清理')
                )
              })
            ) : null
          ),
          rec ? h('div', { style: S.rec },
            h('div', { style: { flex: '1 1 260px' } },
              h('div', { style: { fontSize: 12, fontWeight: 650 } }, '这台电脑推荐：' + rec.name + ' · ' + rec.label + '（' + fmtSize(rec.gb) + '）'),
              h('div', { style: S.hint }, rec.reason || '')
            ),
            function () {
              var f = families.filter(function (x) { return x.id === rec.familyId })[0]
              var q = f && f.quants.filter(function (x) { return x.id === rec.quantId })[0]
              return f && q ? h('button', { type: 'button', style: S.btnMain, onClick: function () { doDownload(f, q) } }, '下载这个') : null
            }()
          ) : null,
          h('div', { style: S.hint }, '“内存有点紧”表示能跑但会比较慢；“内存不够”表示需要靠硬盘读取，能用但明显更慢；“空间不足”表示硬盘也放不下。'),
          h('div', { style: { display: 'flex', flexDirection: 'column', gap: 16 } },
            familyGroups.map(function (g) {
              var open = vendorOpen(g.key)
              return h('div', { key: g.key, style: { display: 'flex', flexDirection: 'column', gap: 9 } },
                h('div', { style: Object.assign({}, S.vendorHead, { cursor: 'pointer' }), onClick: function () { toggleVendor(g.key) },
                  onKeyDown: function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleVendor(g.key) } },
                  role: 'button', tabIndex: 0, 'aria-expanded': open ? 'true' : 'false' },
                  g.info.logo && VENDOR_LOGOS[g.info.logo]
                    ? h('div', { style: S.vendorLogo }, h('img', { src: VENDOR_LOGOS[g.info.logo], alt: g.info.name, style: S.vendorLogoImg }))
                    : h('div', { style: S.vendorInitial }, g.info.short),
                  h('div', { style: { flex: '1 1 auto', minWidth: 0 } },
                    h('div', { style: { fontSize: 12.5, fontWeight: 700, letterSpacing: '-0.01em' } }, g.info.name),
                    h('div', { style: S.hint }, g.items.length + ' 个模型 · 点一下展开可选压缩档')
                  ),
                  h('span', { style: S.vendorCount }, g.items.length + ' 个'),
                  h('span', { style: Object.assign({}, S.arrow, { transform: open ? 'rotate(90deg)' : 'rotate(0deg)', transition: 'transform .15s ease' }), 'aria-hidden': true }, '›')
                ),
                open ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 9 } },
                  g.items.map(function (f) {
              var open = expanded === f.id
              var best = f.quants.filter(function (q) { return q.fit === 'gpu' || q.fit === 'ram' }).sort(function (a, b) { return b.bits - a.bits })[0]
              return h('div', { key: f.id, style: S.accordion },
                h('div', { style: S.familyHead, onClick: function () { setExpanded(open ? '' : f.id) } },
                  h('div', { style: { flex: '1 1 auto', minWidth: 0 } },
                    h('div', { style: { fontSize: 13, fontWeight: 650, display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' } },
                      f.name,
                      h(Badge, null, f.params + ' ' + f.arch),
                      h(Badge, null, f.tag),
                      f.contextLength ? h(Badge, { color: SUB, bg: SURFACE_1 }, Math.round(f.contextLength / 1024) + 'K 上下文') : null,
                      (f.caps || []).map(function (c) { return CAP_LABELS[c] ? h(Badge, { key: c, color: TEAL, bg: tint(C.accent, 9) }, CAP_LABELS[c]) : null })
                    ),
                    h('div', { style: S.hint }, f.vendor + ' · ' + f.quants.length + ' 档' + (best ? ' · 这台电脑可跑 ' + best.label : f.bestFit === 'disk' ? ' · 内存不够，需用硬盘' : ' · 这台电脑放不下') + (f.discovered ? ' · 在线新增' : ''))
                  ),
                  h('span', { style: Object.assign({}, S.arrow, { transform: open ? 'rotate(90deg)' : 'rotate(0deg)', transition: 'transform .15s ease' }), 'aria-hidden': true }, '›')
                ),
                open ? h('div', { style: { padding: '0 12px 8px' } },
                  h('div', { style: S.hint }, f.note || ''),
                  f.quants.map(function (q) {
                    var key = f.id + '/' + q.id
                    var job = jobMap[key]
                    var downloaded = (snap.models || []).some(function (m) { return m.familyId === f.id && m.quantId === q.id })
                    var installed = (snap.models || []).filter(function (m) { return m.familyId === f.id && m.quantId === q.id })[0]
                    return h('div', { key: q.id, style: S.quantRow },
                      h('div', { style: { display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' } },
                        h('span', { style: { fontSize: 12.5, fontWeight: 620, minWidth: 110 } }, q.label),
                        installed ? h('button', { type: 'button', title: installed.favorite ? '取消收藏' : '收藏', style: Object.assign({}, S.btnGhost, { padding: '2px 6px', color: installed.favorite ? C.warning : C.textMuted }), onClick: function () { run({ action: 'favorite', modelId: installed.modelId }, installed.favorite ? '已取消收藏' : '已收藏').catch(function () {}) } }, installed.favorite ? '★' : '☆') : null,
                        installed && installed.alias ? h(Badge, { color: BRAND, bg: tint(C.primary, 10) }, installed.alias) : null,
                        h(FitPill, { fit: q.fit, tight: q.tight }),
                        h('span', { style: S.hint }, fmtSize(q.gb) + ' · 约需内存 ' + q.needRamGB + 'GB'),
                        q.note ? h(Badge, { color: WARN, bg: tint(C.warning,10) }, q.note) : null
                      ),
                      h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
                        downloaded
                          ? h('span', { style: { display: 'inline-flex', gap: 6, alignItems: 'center' } },
                            h(Badge, { color: GOOD, bg: tint(C.success,10) }, '已下载'),
                            h('button', { type: 'button', style: S.btnMain, onClick: function () { run({ action: 'start', familyId: f.id, quantId: q.id }, '正在启动').catch(function () {}) } }, h(Icon, { name: 'play', size: 12 }), ' 启动'),
                            h('button', { type: 'button', style: S.btn, onClick: function () { run({ action: 'openFolder', path: installed ? installed.dir : (snap.config.modelsDir + '\\' + f.id + '\\' + q.id) }, '已打开目录').catch(function () {}) } }, '目录'),
                            h('button', { type: 'button', style: S.btn, onClick: function () {
                              run({ action: 'modelHealth', modelId: installed ? installed.modelId : f.id + '@' + q.id }).then(function (r) {
                                var hh = r.health || {}
                                var bad = Object.keys(hh.checks || {}).filter(function (k) { return hh.checks[k].status !== 'ok' })
                                props.toast({ msg: '体检' + (hh.ok ? '通过' : '发现 ' + bad.length + ' 项异常'), bad: !hh.ok })
                              }).catch(function () {})
                            } }, '体检'),
                            h('button', { type: 'button', style: S.btnDanger, onClick: function () {
                              if (!window.confirm('删除 ' + f.name + ' · ' + q.label + ' 的模型文件？')) return
                              run({ action: 'remove', familyId: f.id, quantId: q.id }, '已删除').catch(function () {})
                            } }, '删除')
                          )
                          : job && (job.status === 'running' || job.status === 'paused')
                            ? h('span', { style: { display: 'inline-flex', gap: 8, alignItems: 'center', flex: '1 1 320px', flexWrap: 'wrap' } },
                              h('span', { style: S.hint }, pctText(job.percent) + ' · ' + fmtBytes(job.doneBytes) + ' / ' + fmtBytes(job.totalBytes) + ' · ' + fmtSpeed(job.bytesPerSec) + ' · 剩余 ' + (job.etaText || '—')),
                              job.status === 'running'
                                ? h('button', { type: 'button', style: S.btn, onClick: function () { run({ action: 'pause', familyId: f.id, quantId: q.id }, '已暂停').catch(function () {}) } }, '暂停')
                                : h('button', { type: 'button', style: S.btnMain, onClick: function () { run({ action: 'resume', familyId: f.id, quantId: q.id }, '继续下载').catch(function () {}) } }, '继续'),
                              h('button', { type: 'button', style: S.btnDanger, onClick: function () { run({ action: 'cancel', familyId: f.id, quantId: q.id }, '已取消下载').catch(function () {}) } }, '取消')
                            )
                            : h('button', { type: 'button', style: S.btnMain, disabled: busy, onClick: function () { doDownload(f, q) } }, h(Icon, { name: 'download', size: 12 }), ' 下载')
                      ),
                      job && (job.status === 'running' || job.status === 'paused') ? h(Bar, { percent: job.percent }) : null,
                      job && job.status === 'error' ? h('div', { style: { color: BAD, fontSize: 11.5 } }, dlErrorText(job)) : null,
                      job && job.status === 'interrupted' ? h('div', { style: { color: WARN, fontSize: 11.5 } }, job.error || '下载中断；重新点下载可续传') : null,
                      job && job.status === 'paused' ? h('div', { style: { color: WARN, fontSize: 11.5 } }, job.error || '已暂停；点继续会从 .part 续传') : null
                    )
                  })
                ) : null
              )
            })
                ) : null
              )
            })
          ),
          h(Card, { title: '手动添加 HuggingFace 模型', sub: '列表里没有的模型，可以填入 HuggingFace 仓库地址和压缩档关键字。' },
            h('div', { style: S.row },
              h('input', { style: S.input, value: customRepo, onChange: function (e) { setCustomRepo(e.target.value) }, placeholder: '作者/仓库，例如 unsloth/Qwen3.5-9B' }),
              h('input', { style: S.input, value: customQuant, onChange: function (e) { setCustomQuant(e.target.value) }, placeholder: '压缩档关键字，例如 Q4_K_M' }),
              h('input', { style: S.input, value: customGb, onChange: function (e) { setCustomGb(e.target.value) }, placeholder: '体积 GB，可留空' }),
              h('button', { type: 'button', style: S.btn, onClick: addCustom }, '添加')
            ),
            h('div', { style: S.hint }, '添加后只是出现在列表里；下载时会核对仓库里真实存在的文件，不会下错分片。')
          ),
          h(Card, { title: '下载记录', sub: '下载完成后模型会自动出现在“我的模型”里，并同步到 Harness。删除记录只清历史，不会删已下载的模型。',
            extra: jobs.length ? h('button', { type: 'button', style: S.btnGhost, onClick: function () { run({ action: 'clearDlRecords' }, '已清空下载记录').catch(function () {}) } }, '清空已完成记录') : null },
            jobs.length ? jobs.slice().reverse().map(function (j) {
              return h('div', { key: j.id || j.key, style: { padding: '6px 0', borderBottom: '1px solid ' + LINE_SOFT } },
                h('div', { style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' } },
                  h('span', { style: { fontSize: 12, fontWeight: 620 } }, j.name + ' · ' + j.label),
                  h(Badge, { color: j.status === 'done' ? GOOD : j.status === 'error' ? BAD : j.status === 'running' ? BRAND : WARN }, j.status === 'done' ? '已完成' : j.status === 'error' ? '失败' : j.status === 'running' ? '下载中' : '已中断'),
                  h('span', { style: S.hint }, pctText(j.percent) + ' · ' + fmtBytes(j.doneBytes) + ' / ' + fmtBytes(j.totalBytes)),
                  j.status === 'running' ? null : h('button', { type: 'button', style: S.btnGhost, onClick: function () {
                    run({ action: 'removeDlRecord', familyId: j.familyId, quantId: j.quantId }, '已删除下载记录').catch(function () {})
                  } }, '删除记录')
                ),
                j.status === 'running' ? h(Bar, { percent: j.percent }) : null,
                j.error ? h('div', { style: { color: BAD, fontSize: 11.5 } }, j.error) : null
              )
            }) : h('div', { style: S.hint }, '还没有下载任务。')
          )
        )
      )
    }

    function SourcesPage(props) {
      var snap = props.snap
      var run = props.run
      var go = props.go
      var [token, setToken] = React.useState('')
      var list = snap.sources || []
      return h('div', null,
        h(SubHeader, { title: '下载源', sub: '按顺序回退，失败自动换源。', onBack: function () { go('root') } }),
        h('div', { style: { display: 'flex', flexDirection: 'column', gap: 12 } },
          h(Card, null,
            list.map(function (s) {
              var active = (snap.config.source || 'auto') === s.id
              return h('button', {
                key: s.id, type: 'button',
                style: { display: 'flex', alignItems: 'center', gap: 10, padding: '11px 2px', border: 0, borderBottom: '1px solid ' + LINE_SOFT, background: 'transparent', color: 'inherit', cursor: 'pointer', textAlign: 'left', fontFamily: 'inherit' },
                onClick: function () { run({ action: 'patch', patch: { source: s.id } }, '下载源已切换为 ' + s.label).catch(function () {}) }
              },
                h('span', {
                  style: { width: 18, height: 18, borderRadius: 999, border: '2px solid ' + (active ? BRAND : LINE), display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flex: 'none' }
                }, active ? h('span', { style: { width: 8, height: 8, borderRadius: 999, background: BRAND } }) : null),
                h('span', { style: { flex: '1 1 auto' } },
                  h('div', { style: { fontSize: 12.5, fontWeight: 620 } }, s.label),
                  h('div', { style: S.hint }, s.hint || '')
                ),
                active ? h(Badge, { color: GOOD, bg: tint(C.success,10) }, '当前') : null
              )
            }),
            h('div', { style: S.hint }, '国内推荐「自动」或「hf-mirror」；新增 AIFastHub 备用镜像。魔搭对部分 Unsloth 仓库也可用，失败会自动换源。')
          ),
          h(Card, { title: 'HuggingFace Token（可选）', sub: '只有下 gated/私有仓库才需要；不填也能下公开模型。填了会以掩码保存。' },
            h('div', { style: S.row },
              h('input', { style: S.input, type: 'password', value: token, onChange: function (e) { setToken(e.target.value) }, placeholder: snap.config.hfTokenMasked ? '已保存 ' + snap.config.hfTokenMasked + '，输入新值可替换' : 'hf_...' }),
              h('button', { type: 'button', style: S.btnMain, disabled: !token.trim(), onClick: function () {
                run({ action: 'patch', patch: { hfToken: token.trim() } }, 'Token 已保存').then(function () { setToken('') }).catch(function () {})
              } }, '保存'),
              h('button', { type: 'button', style: S.btn, onClick: function () { run({ action: 'patch', patch: { hfToken: '' } }, '已清除 Token').catch(function () {}) } }, '清除')
            )
          )
        )
      )
    }

    function GenerationPage(props) {
      var snap = props.snap
      var run = props.run
      var go = props.go
      var [ctx, setCtx] = React.useState(String(snap.config.runtime.ctx || 1048576))
      var [effort, setEffort] = React.useState(snap.config.harness.reasoningEffort || 'medium')
      var [runtimeEffort, setRuntimeEffort] = React.useState(snap.config.runtime.reasoningEffort || 'default')
      var [showThinking, setShowThinking] = React.useState(snap.config.gateway.showThinking !== false)
      var [prompt, setPrompt] = React.useState('你好，用一句话介绍你自己。')
      var [test, setTest] = React.useState(null)
      var [busy, setBusy] = React.useState(false)
      function save() {
        run({ action: 'patch', patch: { gateway: { showThinking: showThinking }, runtime: { ctx: Number(ctx) || 1048576, reasoningEffort: runtimeEffort }, harness: { reasoningEffort: effort } } }, '生成参数已保存').catch(function () {})
      }
      function runTest() {
        setBusy(true)
        run({ action: 'chat', prompt: prompt, start: true, reasoningEffort: effort, maxTokens: 512 }, '').then(function (r) { setTest(r) }).catch(function () {}).finally(function () { setBusy(false) })
      }
      return h('div', null,
        h(SubHeader, { title: '回答设置', sub: '控制一次能记住多少内容、要思考多久；也可以在这里试一句话。', onBack: function () { go('root') } }),
        h('div', { style: { display: 'flex', flexDirection: 'column', gap: 12 } },
          h(Card, { title: '默认回答参数', sub: '一般不用改；插件会按模型能力和电脑内存自动调整。' },
            h(Field, { label: '一次能记住多少内容' },
              h('input', { style: S.input, type: 'number', min: 512, max: 1048576, step: 512, value: ctx, onChange: function (e) { setCtx(e.target.value) } }),
              h('span', { style: S.hint }, '个词（token）')
            ),
            h(Field, { label: '思考多久' },
              h('select', { style: S.select, value: effort, onChange: function (e) { setEffort(e.target.value) } },
                h('option', { value: 'off' }, '不思考（最快）'),
                h('option', { value: 'low' }, '想一点（较快）'),
                h('option', { value: 'medium' }, '正常思考（均衡）'),
                h('option', { value: 'high' }, '认真思考（更慢）')
              )
            ),
            h(Field, { label: '模型默认思考档' },
              h('select', { style: S.select, value: runtimeEffort, onChange: function (e) { setRuntimeEffort(e.target.value) } },
                h('option', { value: 'default' }, '跟随模型自己的设置'),
                h('option', { value: 'off' }, '不思考'),
                h('option', { value: 'low' }, '想一点'),
                h('option', { value: 'medium' }, '正常思考'),
                h('option', { value: 'high' }, '认真思考')
              )
            ),
            h(Field, { label: '显示思考过程' },
              h(Toggle, { on: showThinking, onChange: setShowThinking }),
              h('span', { style: S.hint }, showThinking ? '对话里会出现“思考”折叠块；会多花一些时间，电脑慢时更明显。' : '直接给答案，不展示思考过程，回答更快。')
            ),
            h('button', { type: 'button', style: S.btnMain, onClick: save }, '保存设置'),
            h('div', { style: S.hint }, '不同模型支持的思考档位不完全一样；不支持时会自动忽略，不影响正常回答。')
          ),
          h(Card, { title: '试一句', sub: '用当前本地模型回答一句话；如果还没启动，会先尝试启动推荐模型。' },
            h('textarea', { style: Object.assign({}, S.input, { minHeight: 74, padding: 9, resize: 'vertical', width: '100%' }), value: prompt, onChange: function (e) { setPrompt(e.target.value) } }),
            h('div', { style: S.row },
              h('button', { type: 'button', style: S.btnMain, disabled: busy || !prompt.trim(), onClick: runTest }, busy ? '正在回答…' : '发送测试'),
              h('span', { style: S.hint }, snap.runtime.server.status === 'running' ? '正在使用：' + (snap.runtime.server.modelName || '') : '本地服务还没启动')
            ),
            busy ? h(MediaWaitingCard, { percent: 72, mode: 'image', model: (snap.runtime.server && snap.runtime.server.modelName) || '本地模型', label: '正在生成回复', hint: '第一句通常慢一点；可以换更小的模型，或把“记住多少内容”调小。' }) : null,
            test ? h('div', { style: { marginTop: 6 } },
              test.reasoning ? h('div', { style: Object.assign({}, S.code, { marginBottom: 6, color: MUTED }) }, '思考：' + test.reasoning.slice(0, 500)) : null,
              h('div', { style: S.code }, test.text || '(空回复)'),
              h('div', { style: S.hint }, '模型：' + (test.model || '') + (test.usage ? ' · 用量 ' + (test.usage.total_tokens || test.usage.completion_tokens || '?') + ' 个词' : ''))
            ) : null
          )
        )
      )
    }

    function DriverPage(props) {
      var snap = props.snap
      var run = props.run
      var go = props.go
      var drivers = snap.drivers || { list: [] }
      var list = Array.isArray(drivers.list) ? drivers.list : []
      var [urls, setUrls] = React.useState({})
      var [picked, setPicked] = React.useState({})
      var [busy, setBusy] = React.useState('')
      function setUrl(id, v) { setUrls(Object.assign({}, urls, { [id]: v })) }
      function pick(id) {
        run({ action: 'pickFile' }).then(function (r) {
          if (r && r.path) setPicked(Object.assign({}, picked, { [id]: r.path }))
        }).catch(function () {})
      }
      function install(d) {
        if (busy) return
        var id = d.id
        var source = picked[id] || ''
        var url = (urls[id] || '').trim()
        if (d.downloadable && !source && !url && (id === 'magnitude' || id === 'tela' || (id === 'stratum' && !d.installed))) {
          return run({ action: 'driverInstall', id: id }, '').catch(function () {})
        }
        setBusy(id)
        var msg = id === 'llamacpp' ? '已开始下载 llama.cpp；进度会显示在这里'
          : id === 'media' ? '正在准备 sd.cpp 媒体引擎'
            : id === 'ffmpeg' ? '正在下载 FFmpeg'
              : '正在安装 ' + d.name
        run({ action: 'driverInstall', id: id, source: source, url: url }, msg).then(function () {
          setPicked(Object.assign({}, picked, { [id]: '' }))
          setUrls(Object.assign({}, urls, { [id]: '' }))
        }).catch(function () {}).finally(function () { setBusy('') })
      }
      function check() {
        run({ action: 'driverStatus' }, '驱动状态已刷新').catch(function () {})
      }
      function row(d) {
        var job = d.job || {}
        var running = job.status === 'running' || job.status === 'resolving'
        var percent = Math.max(0, Math.min(100, Number(job.percent) || (d.installed ? 100 : 0)))
        var needsSource = d.id === 'magnitude' || d.id === 'tela' || (d.id === 'stratum' && !d.installed)
        var showSource = needsSource
        return h('div', { key: d.id, style: { padding: '11px 0', borderBottom: '1px solid ' + LINE_SOFT } },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' } },
            h('div', { style: { fontSize: 13, fontWeight: 650 } }, d.name),
            d.bundled ? h(Badge, { color: TEAL, bg: tint(C.accent, 10) }, '随包内置')
              : d.installed ? h(Badge, { color: GOOD, bg: tint(C.success, 10) }, '已安装')
                : h(Badge, { color: WARN, bg: tint(C.warning, 10) }, '未安装'),
            d.version ? h(Badge, null, String(d.version)) : null,
            d.group ? h(Badge, null, d.group) : null
          ),
          h('div', { style: Object.assign({}, S.hint, { marginTop: 4 }) }, d.desc || ''),
          h('div', { style: Object.assign({}, S.hint, { marginTop: 3 }) },
            '位置：' + (d.path || '—') + (d.source ? ' · 来源：' + d.source : '')
          ),
          d.note ? h('div', { style: Object.assign({}, S.hint, { marginTop: 3, color: d.installed ? SUB : WARN }) }, d.note) : null,
          running ? h('div', { style: { marginTop: 7 } },
            h(Bar, { percent: percent }),
            h('div', { style: Object.assign({}, S.hint, { marginTop: 4 }) },
              (job.message || '正在下载 / 安装…') + ' · ' + Math.round(percent) + '%' + (job.error ? ' · ' + job.error : '')
            )
          ) : null,
          job.status === 'error' && job.error ? h('div', { style: Object.assign({}, S.hint, { color: BAD, marginTop: 4 }) }, '上次失败：' + job.error) : null,
          showSource ? h('div', { style: Object.assign({}, S.row, { marginTop: 8 }) },
            h('input', {
              style: S.input, value: urls[d.id] || '', placeholder: '粘贴 ' + d.name + ' 安装包 zip 链接（https://…）',
              onChange: function (e) { setUrl(d.id, e.target.value) },
            }),
            h('button', { type: 'button', style: S.btn, onClick: function () { pick(d.id) } }, h(Icon, { name: 'folder', size: 13 }), ' 选择本地 zip'),
            h('button', { type: 'button', style: S.btnMain, disabled: busy === d.id, onClick: function () { install(d) } }, h(Icon, { name: 'download', size: 13 }), busy === d.id ? ' 安装中…' : d.installed ? ' 覆盖安装' : ' 安装')
          ) : null,
          picked[d.id] ? h('div', { style: Object.assign({}, S.hint, { marginTop: 3 }) }, '本地安装包：' + picked[d.id]) : null,
          h('div', { style: Object.assign({}, S.row, { marginTop: 8 }) },
            d.id === 'llamacpp' || d.id === 'media' || d.id === 'ffmpeg'
              ? h('button', {
                  type: 'button', style: d.installed ? S.btn : S.btnMain, disabled: running || busy === d.id,
                  onClick: function () { install(d) },
                }, h(Icon, { name: running ? 'refresh' : 'download', size: 13 }), running ? ' 下载中…' : d.installed ? ' 修复 / 重新下载' : ' 下载 / 安装')
              : null,
            d.id === 'stratum' && !d.installed
              ? h('button', { type: 'button', style: S.btnMain, disabled: busy === d.id, onClick: function () { install(d) } }, h(Icon, { name: 'download', size: 13 }), busy === d.id ? ' 安装中…' : ' 安装 Stratum')
              : null,
            d.installed && d.path ? h('button', { type: 'button', style: S.btn, onClick: function () { run({ action: 'openFolder', path: d.dir || d.path }, '已打开目录').catch(function () {}) } }, h(Icon, { name: 'folder', size: 13 }), ' 打开位置') : null,
            h('button', { type: 'button', style: S.btnGhost, onClick: check }, h(Icon, { name: 'refresh', size: 13 }), ' 重新检测')
          )
        )
      }
      var groups = []
      list.forEach(function (d) {
        var g = groups.filter(function (x) { return x.label === d.group })[0]
        if (!g) { g = { label: d.group || '其他', items: [] }; groups.push(g) }
        g.items.push(d)
      })
      return h('div', null,
        h(SubHeader, {
          title: '驱动设置', sub: '本机运行引擎按需下载 / 修复；默认包只带 Stratum，完整包全部内置。',
          onBack: function () { go('root') },
        }),
        h('div', { style: { display: 'flex', flexDirection: 'column', gap: 12 } },
          h(Card, { title: '驱动总览', sub: '已就绪 ' + (drivers.installed || 0) + ' / ' + (drivers.total || list.length) + ' 个。安装位置由插件管理，不复制到系统目录。' },
            h('div', { style: S.row },
              h('button', { type: 'button', style: S.btn, onClick: check }, h(Icon, { name: 'refresh', size: 13 }), ' 刷新状态'),
              h('button', { type: 'button', style: S.btnGhost, onClick: function () { run({ action: 'openFolder', path: drivers.root }, '已打开驱动目录').catch(function () {}) } }, h(Icon, { name: 'folder', size: 13 }), ' 打开驱动目录'),
              h('span', { style: S.hint }, '安装包只接受 .zip；解压后必须能找到对应可执行文件，否则不会覆盖现有版本。')
            ),
            h('div', { style: Object.assign({}, S.hint, { marginTop: 7 }) },
              'Stratum 与 sd.cpp / llama.cpp 走不同参数；驱动装好后到「速度与内存 → 运行引擎选择」切换。Magnitude / Tela 目前只做安装与状态检测，不改写它们的启动参数。'
            )
          ),
          groups.map(function (g) {
            return h(Card, { key: g.label, title: g.label, sub: g.items.length + ' 个驱动' }, g.items.map(row))
          })
        )
      )
    }

    function PerformancePage(props) {
      var snap = props.snap
      var run = props.run
      var go = props.go
      var hw = snap.hardware || {}
      var rt = snap.runtime || {}
      var cfgRt = snap.config.runtime || {}
      var srv = rt.server || {}
      var srvPlan = srv.tierPlan || null
      var srvMemory = srv.memory || null
      var manualFit = /(?:^|\s)--fit(?:=|\s|$)/.test(String(cfgRt.extraArgs || ''))
      var manualParallel = /(?:^|\s)(?:--parallel|-np)(?:=|\s|$)/.test(String(cfgRt.extraArgs || ''))
      var manualCheckpoints = /(?:^|\s)(?:--ctx-checkpoints|--swa-checkpoints|-ctxcp)(?:=|\s|$)/.test(String(cfgRt.extraArgs || ''))
      var parallelRecommend = (Number(hw.vramGB) || 0) >= 12 ? 4 : (Number(hw.vramGB) || 0) >= 8 ? 2 : 1
      var srvSlots = Number(srv.totalSlots) || Number(srv.parallel) || 1
      var srvCheckpoints = (srv.ctxCheckpoints == null || srv.ctxCheckpoints === '') ? null : (Number.isFinite(Number(srv.ctxCheckpoints)) ? Number(srv.ctxCheckpoints) : null)
      var srvSliding = Boolean(srv.slidingWindow || (srv.ctxCheckpointPlan && srv.ctxCheckpointPlan.sliding))
      var srvRunning = Number(snap.gateway && snap.gateway.queue && snap.gateway.queue.running) || 0
      var srvWaiting = Number(snap.gateway && snap.gateway.queue && snap.gateway.queue.waiting) || 0
      var boot = snap.boot || null
      var bootStages = boot && boot.stages ? Object.keys(boot.stages).map(function (k) { return [k, Number(boot.stages[k]) || 0] }) : []
      var gatewayLimit = Number(snap.gateway && snap.gateway.maxConcurrent) || 1
      var kvUnified = Boolean(srv.parallelPlan && srv.parallelPlan.kvUnified)
      var pluginFitText = srvPlan
        ? ((Math.round((Number(srvPlan.gpuGB || 0) + Number(srvPlan.kvGB || 0)) * 10) / 10) + ' GB 显存 · ' + (srvPlan.ramNeedGB || 0) + ' GB 内存')
        : '—'
      var [form, setForm] = React.useState({
        threads: String(cfgRt.threads || 0), ngl: String(cfgRt.ngl ?? -1), tiered: cfgRt.tiered !== false, ctx: String(cfgRt.ctx || 1048576),
        fit: cfgRt.fit || 'auto', fitCtx: String(cfgRt.fitCtx || 4096), fitTarget: cfgRt.fitTarget || '',
        flashAttn: cfgRt.flashAttn || 'auto', kvCache: cfgRt.kvCache || 'f16',
        batch: String(cfgRt.batch || 512), ubatch: String(cfgRt.ubatch || 256), parallel: String(cfgRt.parallel || 1),
        parallelMode: (cfgRt.parallelMode === 'manual' || Number(cfgRt.parallel) > 1) ? 'manual' : 'auto',
        ctxCheckpoints: String(cfgRt.ctxCheckpoints ?? 8),
        ctxCheckpointsMode: cfgRt.ctxCheckpointsMode === 'manual' ? 'manual' : 'auto',
        mmap: cfgRt.mmap !== false, mlock: Boolean(cfgRt.mlock), warmup: cfgRt.warmup !== false,
        extraArgs: cfgRt.extraArgs || '', path: cfgRt.path || '',
        engine: cfgRt.engine || 'llamacpp', diskinferPath: cfgRt.diskinferPath || '',
        stratumPath: cfgRt.stratumPath || '',
        diskArenaMiB: String(cfgRt.diskArenaMiB || 0), diskMoe: cfgRt.diskMoe !== false,
        diskMaxCtx: String(cfgRt.diskMaxCtx || 65536),
      })
      var [specForm, setSpecForm] = React.useState({
        type: cfgRt.specType || 'auto',
        min: String(cfgRt.ngramMin ?? 48),
        max: String(cfgRt.ngramMax ?? 64),
        match: String(cfgRt.ngramMatch ?? 24),
      })
      var cfgGw = snap.config.gateway || {}
      var [gwForm, setGwForm] = React.useState({
        mode: cfgGw.maxConcurrentMode === 'manual' ? 'manual' : 'auto',
        value: String(cfgGw.maxConcurrent || 1),
      })
      var specAdvice = (snap.gateway && snap.gateway.lastRequest && snap.gateway.lastRequest.specAdvice) || null
      var specLast = (snap.gateway && snap.gateway.lastRequest && snap.gateway.lastRequest.spec) || null
      var specAgg = (snap.gateway && snap.gateway.metrics && snap.gateway.metrics.spec) || {}
      function set(k, v) { setForm(Object.assign({}, form, { [k]: v })) }
      function save(extra) {
        var patch = {
          threads: Number(form.threads) || 0,
          ngl: Number(form.ngl),
          tiered: Boolean(form.tiered),
          ctx: Number(form.ctx) || 1048576,
          fit: form.fit || 'auto',
          fitCtx: Number(form.fitCtx) || 4096,
          fitTarget: form.fitTarget || '',
          flashAttn: form.flashAttn,
          kvCache: form.kvCache,
          batch: Number(form.batch) || 512,
          ubatch: Number(form.ubatch) || 256,
          parallel: form.parallelMode === 'auto' ? 1 : (Number(form.parallel) || 1),
          parallelMode: form.parallelMode || 'auto',
          ctxCheckpoints: form.ctxCheckpointsMode === 'auto' ? 8 : (Number(form.ctxCheckpoints) || 0),
          ctxCheckpointsMode: form.ctxCheckpointsMode || 'auto',
          mmap: Boolean(form.mmap),
          mlock: Boolean(form.mlock),
          warmup: Boolean(form.warmup),
          extraArgs: form.extraArgs || '',
          path: form.path || '',
          engine: form.engine || 'llamacpp',
          diskinferPath: form.diskinferPath || '',
          stratumPath: form.stratumPath || '',
          diskArenaMiB: Number(form.diskArenaMiB) || 0,
          diskMoe: Boolean(form.diskMoe),
          diskMaxCtx: Number(form.diskMaxCtx) || 65536,
        }
        run({ action: 'patch', patch: { runtime: Object.assign(patch, extra || {}) } }, '参数已保存；重启服务后生效').catch(function () {})
      }
      function lowMem() {
        var next = Object.assign({}, form, { ctx: '2048', kvCache: 'q8_0', batch: '128', ubatch: '64', ngl: '0', tiered: false, threads: '0', mmap: true, mlock: false, fit: 'off', parallelMode: 'manual', parallel: '1' })
        setForm(next)
        run({ action: 'patch', patch: { runtime: {
          ctx: 2048, kvCache: 'q8_0', batch: 128, ubatch: 64, ngl: 0, tiered: false, threads: 0, mmap: true, mlock: false, fit: 'off', parallelMode: 'manual', parallel: 1,
        } } }, '已切换到省内存模式，重启后生效').catch(function () {})
      }
      function saveSpec() {
        var type = specForm.type || 'auto'
        var patch = {
          specType: type,
          ngramMin: Number(specForm.min) || 48,
          ngramMax: Number(specForm.max) || 64,
          ngramMatch: Number(specForm.match) || 24,
        }
        run({ action: 'patch', patch: { runtime: patch } }, 'ngram 档位已保存；重启模型后生效').catch(function () {})
      }
      function saveContext() {
        run({ action: 'patch', patch: { runtime: {
          fit: form.fit || 'auto',
          fitCtx: Number(form.fitCtx) || 4096,
          ctxCheckpoints: form.ctxCheckpointsMode === 'auto' ? 8 : (Number(form.ctxCheckpoints) || 0),
          ctxCheckpointsMode: form.ctxCheckpointsMode || 'auto',
        } } }, '上下文参数已保存；重启模型后生效').catch(function () {})
      }
      function saveConcurrency() {
        var parallel = form.parallelMode === 'auto' ? 1 : Math.max(1, Math.min(8, Number(form.parallel) || 1))
        var maxConcurrent = gwForm.mode === 'auto' ? 1 : Math.max(1, Math.min(8, Number(gwForm.value) || 1))
        run({ action: 'patch', patch: {
          runtime: { parallel: parallel, parallelMode: form.parallelMode || 'auto' },
          gateway: { maxConcurrent: maxConcurrent, maxConcurrentMode: gwForm.mode || 'auto' },
        } }, '并发参数已保存；模型槽位重启后生效，网关上限立即生效').catch(function () {})
      }
      function saveEngine(restart) {
        var patch = {
          engine: form.engine || 'llamacpp',
          diskinferPath: form.diskinferPath || '',
          stratumPath: form.stratumPath || '',
          diskArenaMiB: Number(form.diskArenaMiB) || 0,
          diskMoe: Boolean(form.diskMoe),
          diskMaxCtx: Number(form.diskMaxCtx) || 65536,
        }
        run({ action: 'patch', patch: { runtime: patch } }, '引擎设置已保存').then(function () {
          if (restart && rt.server && rt.server.status === 'running') {
            return run({ action: 'restart', modelId: rt.server.modelId, ctx: rt.server.ctx }, '正在用新引擎重启模型…')
          }
        }).catch(function () {})
      }
      return h('div', null,
        h(SubHeader, { title: '速度与内存', sub: '看看这台电脑能跑多快；内存不够时，用下面的方案省一省。', onBack: function () { go('root') } }),
        h('div', { style: { display: 'flex', flexDirection: 'column', gap: 12 } },
          h('div', { style: S.metricRow },
            h('div', { style: S.metric }, h('div', { style: S.metricVal }, shortCpu(hw.cpu && hw.cpu.name)), h('div', { style: S.metricLab }, (hw.cpu ? hw.cpu.cores + 'C/' + hw.cpu.threads + 'T' : 'CPU'))),
            h('div', { style: S.metric }, h('div', { style: S.metricVal }, (hw.ramGB || '?') + ' GB'), h('div', { style: S.metricLab }, '内存 · 剩余 ' + (hw.ramFreeGB || '?') + ' GB')),
            h('div', { style: S.metric }, h('div', { style: S.metricVal }, hw.primaryGpu ? shortGpu(hw.primaryGpu.name) : '无独立显卡'), h('div', { style: S.metricLab }, '显存 ' + (hw.vramGB || 0) + ' GB · 使用 ' + (hw.backend === 'vulkan' ? '显卡' : 'CPU'))),
            h('div', { style: S.metric }, h('div', { style: S.metricVal }, (snap.disk.freeGB == null ? '?' : snap.disk.freeGB) + ' GB'), h('div', { style: S.metricLab }, '模型所在硬盘剩余 · ' + snap.config.modelsDir))
          ),
          h(Card, { title: '上次启动耗时', sub: boot ? (boot.totalMs + ' ms · ' + (boot.slow && boot.slow.length ? '偏慢：' + boot.slow.map(function (x) { return x.name + ' ' + x.ms + 'ms' }).join('、') : '各阶段正常')) : '本次会话还没有启动记录' },
            boot ? h('div', { style: S.metricRow },
              bootStages.map(function (s) {
                return h('div', { key: s[0], style: S.metric },
                  h('div', { style: S.metricVal }, s[1] + ' ms'),
                  h('div', { style: S.metricLab }, ({ pluginLoad: '插件载入', configRead: '读配置', runtimeProbe: '接管探测', gatewayStart: '网关', apiStart: 'API 服务', watcher: '监听器', scan: '扫描模型' })[s[0]] || s[0])
                )
              })
            ) : h('div', { style: S.hint }, '重启插件后再看；启动记录会写到数据目录的 boot.json。')
          ),
          h(Card, { title: '这台电脑的推荐方案', sub: snap.supply && snap.supply.activeModel ? '当前模型：' + snap.supply.activeModel.name : '启动模型后，会按显卡和内存给出“质量优先 / 均衡 / 省内存”三档。' },
            (snap.supply && Array.isArray(snap.supply.profiles)) ? h('div', { style: S.metricRow },
              snap.supply.profiles.map(function (p) {
                var active = snap.supply.profile === p.id;
                return h('div', { key: p.id, style: S.metric },
                  h('div', { style: S.metricVal }, p.label + ' · 记住 ' + Math.round(p.ctx / 1024) + 'K'),
                  h('div', { style: S.metricLab }, '约 ' + p.vramGB + ' GB · 缓存 ' + p.kvCache + (p.gpuFit ? ' · 可放显卡' : ' · 用内存')),
                  h('div', { style: { fontSize: 10.5, color: MUTED, marginTop: 2 } }, p.note),
                  h('button', {
                    type: 'button',
                    style: Object.assign({}, S.btn, { marginTop: 6, fontSize: 11, padding: '4px 8px', opacity: active ? 0.65 : 1 }),
                    disabled: active,
                    onClick: function () { run({ action: 'setSupplyProfile', profile: p.id }, '已切换到' + p.label + '，模型会按新方案重启').catch(function () {}) }
                  }, active ? '正在使用' : '用这个方案')
                );
              })
            ) : h('div', { style: S.hint }, '还没有可计算的模型；先下载并启动一个。'),
            (snap.supply && snap.supply.recommended) ? h('div', { style: S.hint }, '建议：' + snap.supply.recommended.label + '（记住 ' + snap.supply.recommended.ctx + '，约 ' + snap.supply.recommended.vramGB + ' GB）。实际会按模型文件和运行时再校正。') : null
          ),
          h(Card, { title: '只用本机，不联网', sub: '开启后不下载模型、不检查更新，只使用已经下好的模型。' },
            h('div', { style: S.row },
              h('button', {
                type: 'button',
                style: S.btn,
                onClick: function () {
                  var next = !(snap.supply && snap.supply.offlineOnly);
                  run({ action: 'patch', patch: { supply: { offlineOnly: next } } }, next ? '已开启纯本地模式：联网下载/更新已禁用' : '已关闭纯本地模式：可联网下载和更新').catch(function () {})
                }
              }, (snap.supply && snap.supply.offlineOnly) ? '已开启 · 点击关闭' : '未开启 · 点击开启')
            ),
            h('div', { style: S.hint }, (snap.supply && snap.supply.offlineOnly)
              ? '现在只使用电脑上已有的模型和引擎；下载按钮会提示“只用本机模式已开启”。'
              : '下载模型、更新插件、刷新列表仍会访问外网。')
          ),
          h(Card, { title: '模型放在哪里', sub: '优先放显存，其次放内存，实在不够才从硬盘读。启动时自动计算。' },
            (rt.server && rt.server.diskStream)
              ? h('div', { style: S.metricRow },
                  h('div', { style: S.metric }, h('div', { style: S.metricVal }, (rt.server.arenaMiB || 0) + ' MB'), h('div', { style: S.metricLab }, 'arena · 按节点读入')),
                  h('div', { style: S.metric }, h('div', { style: S.metricVal }, rt.server.diskMoe ? '开' : '关'), h('div', { style: S.metricLab }, 'MoE 专家快路径')),
                  h('div', { style: S.metric }, h('div', { style: S.metricVal }, String((rt.server.diskShards || []).length)), h('div', { style: S.metricLab }, 'PLE / engram 附加文件')),
                  h('div', { style: S.metric }, h('div', { style: S.metricVal }, '硬盘直读'), h('div', { style: S.metricLab }, '模型不常驻内存'))
                )
              : (rt.server && rt.server.tierPlan) ? h('div', { style: S.metricRow },
              h('div', { style: S.metric }, h('div', { style: S.metricVal }, rt.server.tierPlan.ngl + ' / ' + rt.server.tierPlan.blockCount), h('div', { style: S.metricLab }, '层放显卡 · 使用 ' + rt.server.tierPlan.backend)),
              h('div', { style: S.metric }, h('div', { style: S.metricVal }, (Math.round((rt.server.tierPlan.gpuGB + rt.server.tierPlan.kvGB) * 10) / 10) + ' GB'), h('div', { style: S.metricLab }, '显存占用 · 模型 ' + rt.server.tierPlan.gpuGB + ' + 缓存 ' + rt.server.tierPlan.kvGB)),
              h('div', { style: S.metric }, h('div', { style: S.metricVal }, rt.server.tierPlan.ramNeedGB + ' GB'), h('div', { style: S.metricLab }, '其余层需要内存')),
              h('div', { style: S.metric }, h('div', { style: S.metricVal }, rt.server.tierPlan.diskBacked ? '是' : '否'), h('div', { style: S.metricLab }, '内存不够时从硬盘读'))
            ) : h('div', { style: S.hint }, '先启动一个模型，这里会显示本次显存、内存和硬盘的分配结果。'),
            (rt.server && rt.server.diskStream)
              ? h('div', { style: S.hint }, '硬盘直读模式不会一次把整个模型装进内存：每次只读当前计算需要的那部分，算完就释放。速度接近硬盘连续读取。')
              : (rt.server && rt.server.tierPlan) ? h('div', { style: S.hint }, rt.server.tierPlan.note) : null
          ),
          h(Card, { title: '显存方案对照', sub: '插件预估只用于推荐；启动后以 llama.cpp 的 /models.memory.effective 为准。' },
            (srv.status === 'running')
              ? h('div', { style: S.metricRow },
                  h('div', { style: S.metric }, h('div', { style: S.metricVal }, fitModeText(srv.fit)), h('div', { style: S.metricLab }, '当前 --fit 方案')),
                  h('div', { style: S.metric }, h('div', { style: S.metricVal }, pluginFitText), h('div', { style: S.metricLab }, '插件预估 · 模型 + KV / 其余内存')),
                  h('div', { style: S.metric }, h('div', { style: S.metricVal }, fmtMemoryNode(srvMemory)), h('div', { style: S.metricLab }, '/models.memory.effective')),
                  h('div', { style: S.metric }, h('div', { style: S.metricVal }, String(Number(srv.totalSlots) || 1)), h('div', { style: S.metricLab }, '服务端 total_slots'))
                )
              : h('div', { style: S.hint }, '启动一个模型后，这里会并列显示插件的显存预估和运行时实际报告。'),
            manualFit
              ? h('div', { style: Object.assign({}, S.hint, { marginTop: 8, color: WARN }) }, '额外参数里检测到手工 --fit，插件不会覆盖；当前方案会标为“手工参数接管”。')
              : h('div', { style: Object.assign({}, S.hint, { marginTop: 8 }) }, '自动模式默认 --fit on，最小上下文 4096；显式填了 ngl 或 ctx、或手工写 --fit 时自动让位。')
          ),
          h(Card, { title: '推理参数 · 三组', sub: '投机解码、上下文、并发各一组；每组显示当前值、保存后值和推荐来源。' },
            h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(230px,1fr))', gap: 12 } },
              h('div', { style: Object.assign({}, S.group, { border: '1px solid ' + LINE, borderRadius: 12, padding: 10, background: SURFACE }) },
                h('div', { style: S.groupLabel }, '投机解码'),
                h(Field, { label: '类型（--spec-type）' },
                  h('select', { style: S.select, value: specForm.type, onChange: function (e) { setSpecForm(Object.assign({}, specForm, { type: e.target.value })) } },
                    [['auto', '自动 · 跟随草稿开关'], ['off', '关闭'], ['draft-simple', '草稿模型 draft-simple'], ['ngram-mod', 'ngram 免草稿 ngram-mod']].map(function (x) { return h('option', { key: x[0], value: x[0] }, x[1]) })
                  )
                ),
                h('div', { style: S.row },
                  h('span', { style: S.hint }, 'n-min'), h('input', { style: Object.assign({}, S.input, { width: 64 }), type: 'number', min: 4, max: 64, value: specForm.min, onChange: function (e) { setSpecForm(Object.assign({}, specForm, { min: e.target.value })) } }),
                  h('span', { style: S.hint }, 'n-max'), h('input', { style: Object.assign({}, S.input, { width: 64 }), type: 'number', min: 4, max: 128, value: specForm.max, onChange: function (e) { setSpecForm(Object.assign({}, specForm, { max: e.target.value })) } }),
                  h('span', { style: S.hint }, 'n-match'), h('input', { style: Object.assign({}, S.input, { width: 64 }), type: 'number', min: 4, max: 64, value: specForm.match, onChange: function (e) { setSpecForm(Object.assign({}, specForm, { match: e.target.value })) } })
                ),
                h('button', { type: 'button', style: Object.assign({}, S.btn, { alignSelf: 'flex-start' }), onClick: saveSpec }, '保存投机参数'),
                h(ParamDiff, { current: srv.status === 'running' ? (srv.specType || '未记录') : (cfgRt.specType || 'auto'), next: specForm.type, source: '模型 <2B 且重复前缀 ≥ n-match 时建议 ngram' }),
                specAdvice ? h('div', { style: Object.assign({}, S.hint, { color: specAdvice.suggest ? WARN : SUB }) },
                  specAdvice.reason,
                  specAdvice.suggest ? h('button', { type: 'button', style: Object.assign({}, S.btnGhost, { marginLeft: 8, fontSize: 11, padding: '3px 8px' }), onClick: function () {
                    setSpecForm(Object.assign({}, specForm, { type: 'ngram-mod' }))
                    run({ action: 'patch', patch: { runtime: { specType: 'ngram-mod' } } }, '已切到 ngram-mod；重启模型后生效').catch(function () {})
                  } }, '采用建议') : null
                ) : null,
                specLast ? h('div', { style: S.hint }, '最近：drafts ' + (specLast.draftTokens || 0) + ' · 接受 ' + (specLast.acceptedTokens || 0) + ' · ' + (specLast.acceptRatePct || 0) + '%') : null,
                (specAgg && specAgg.samples) ? h('div', { style: S.hint }, '累计 ' + specAgg.samples + ' 次 · 接受率 ' + (specAgg.acceptRatePct || 0) + '%') : null
              ),
              h('div', { style: Object.assign({}, S.group, { border: '1px solid ' + LINE, borderRadius: 12, padding: 10, background: SURFACE }) },
                h('div', { style: S.groupLabel }, '上下文'),
                h(Field, { label: '显存自适应（--fit）' },
                  h('select', { style: S.select, value: form.fit, onChange: function (e) { set('fit', e.target.value) } },
                    h('option', { value: 'auto' }, '自动（推荐）'), h('option', { value: 'on' }, '强制开启'), h('option', { value: 'off' }, '关闭')
                  )
                ),
                h(Field, { label: 'fit 最小上下文（--fit-ctx）' },
                  h('input', { style: S.input, type: 'number', min: 1024, max: 131072, step: 1024, value: form.fitCtx, onChange: function (e) { set('fitCtx', e.target.value) } })
                ),
                h(Field, { label: '长会话检查点（--ctx-checkpoints）' },
                  h('select', { style: S.select, value: form.ctxCheckpointsMode, onChange: function (e) { var v = e.target.value; setForm(Object.assign({}, form, { ctxCheckpointsMode: v, ctxCheckpoints: v === 'auto' ? '8' : form.ctxCheckpoints })) } },
                    h('option', { value: 'auto' }, '自动（仅滑窗模型）'), h('option', { value: 'manual' }, '手动')
                  ),
                  form.ctxCheckpointsMode === 'manual' ? h('input', { style: S.input, type: 'number', min: 0, max: 64, value: form.ctxCheckpoints, onChange: function (e) { set('ctxCheckpoints', e.target.value) } }) : null
                ),
                h('button', { type: 'button', style: Object.assign({}, S.btn, { alignSelf: 'flex-start' }), onClick: saveContext }, '保存上下文参数'),
                h(ParamDiff, { current: srv.status === 'running' ? fitModeText(srv.fit) : (cfgRt.fit || 'auto'), next: form.fit, source: fitSourceText(srv.fitSource) + ' · 硬件档 ' + (Number(hw.vramGB) || 0) + 'GB 显存' + (manualFit ? ' · 额外参数已手工指定 --fit' : '') }),
                h(ParamDiff, { current: srv.status === 'running' ? (srvCheckpoints == null ? '未知' : String(srvCheckpoints)) : (cfgRt.ctxCheckpointsMode === 'manual' ? String(cfgRt.ctxCheckpoints ?? 0) : '自动'), next: form.ctxCheckpointsMode === 'manual' ? String(form.ctxCheckpoints) : '自动（滑窗模型 8）', source: (srv.ctxCheckpointSource || '按模型是否滑窗') + (manualCheckpoints ? ' · 额外参数已手工指定 --ctx-checkpoints' : '') })
              ),
              h('div', { style: Object.assign({}, S.group, { border: '1px solid ' + LINE, borderRadius: 12, padding: 10, background: SURFACE }) },
                h('div', { style: S.groupLabel }, '并发'),
                h(Field, { label: '模型槽位（--parallel）' },
                  h('select', { style: S.select, value: form.parallelMode, onChange: function (e) { var v = e.target.value; setForm(Object.assign({}, form, { parallelMode: v, parallel: v === 'auto' ? '1' : form.parallel })) } },
                    h('option', { value: 'auto' }, '自动（按显存分档）'), h('option', { value: 'manual' }, '手动')
                  ),
                  form.parallelMode === 'manual' ? h('input', { style: S.input, type: 'number', min: 1, max: 8, value: form.parallel, onChange: function (e) { set('parallel', e.target.value) } }) : null
                ),
                h(Field, { label: '网关并发上限（maxConcurrent）' },
                  h('select', { style: S.select, value: gwForm.mode, onChange: function (e) { var v = e.target.value; setGwForm(Object.assign({}, gwForm, { mode: v, value: v === 'auto' ? '1' : gwForm.value })) } },
                    h('option', { value: 'auto' }, '自动 · 跟随服务端槽位'), h('option', { value: 'manual' }, '手动')
                  ),
                  gwForm.mode === 'manual' ? h('input', { style: S.input, type: 'number', min: 1, max: 8, value: gwForm.value, onChange: function (e) { setGwForm(Object.assign({}, gwForm, { value: e.target.value })) } }) : null
                ),
                h('button', { type: 'button', style: Object.assign({}, S.btn, { alignSelf: 'flex-start' }), onClick: saveConcurrency }, '保存并发参数'),
                h(ParamDiff, { current: srv.status === 'running' ? String(srvSlots) : String(parallelRecommend), next: form.parallelMode === 'auto' ? String(parallelRecommend) : String(Number(form.parallel) || 1), source: (srv.parallelSource || '硬件档') + ' · ' + (Number(hw.vramGB) || 0) + 'GB 显存 → ' + parallelRecommend + ' 槽' + (manualParallel ? ' · 额外参数已手工指定 --parallel' : '') }),
                h(ParamDiff, { restart: false, current: String(gatewayLimit), next: gwForm.mode === 'auto' ? '跟随槽位' : String(Number(gwForm.value) || 1), source: snap.gateway && snap.gateway.maxConcurrentSource || '服务端槽位' })
              )
            ),
            h('div', { style: Object.assign({}, S.hint, { marginTop: 8 }) }, '每组显示「当前值 → 保存后值」；模型槽位、上下文、投机解码都要重启模型生效，网关并发上限立即生效。'),
            h('details', { style: { marginTop: 10 } },
              h('summary', { style: { cursor: 'pointer', fontSize: 12, fontWeight: 620 } }, '本次启动参数（server.json 回显）'),
              (srv.args && srv.args.length)
                ? h('pre', { style: { margin: '6px 0 0', padding: 8, background: '#0f172a', color: '#d6e4ff', borderRadius: 8, fontSize: 10.5, lineHeight: 1.5, overflowX: 'auto', whiteSpace: 'pre-wrap', wordBreak: 'break-all' } }, maskLaunchArgs(srv.args).join(' '))
                : h('div', { style: S.hint }, '本次没有记录到启动参数；旧版本 server.json 可能没有 args，重启一次模型后会有。')
            )
          ),
          h(Card, { title: '并发槽位', sub: '服务端实际开了几个槽、此刻占了几个；网关上限默认跟着服务端走。' },
            (srv.status === 'running')
              ? h('div', { style: S.metricRow },
                  h('div', { style: S.metric }, h('div', { style: S.metricVal }, String(srvSlots)), h('div', { style: S.metricLab }, 'total_slots · 服务端实际')),
                  h('div', { style: S.metric }, h('div', { style: S.metricVal }, String(srvRunning) + ' / ' + String(gatewayLimit)), h('div', { style: S.metricLab }, '实时占用 / 网关并发上限')),
                  h('div', { style: S.metric }, h('div', { style: S.metricVal }, String(srvWaiting)), h('div', { style: S.metricLab }, '排队等待')),
                  h('div', { style: S.metric }, h('div', { style: S.metricVal }, kvUnified ? '开' : '关'), h('div', { style: S.metricLab }, 'KV unified'))
                )
              : h('div', { style: S.hint }, '启动模型后显示 total_slots 和实时占用。'),
            h('div', { style: Object.assign({}, S.hint, { marginTop: 8 }) },
              '当前机器 ' + (Number(hw.vramGB) || 0) + 'GB 显存 → 推荐 ' + parallelRecommend + ' 槽；' +
              (srv.status === 'running' ? ('本次服务实际 ' + srvSlots + ' 槽，网关上限 ' + gatewayLimit + '（' + ((snap.gateway && snap.gateway.maxConcurrentSource) || 'server') + '）。') : '自动分档会在启动时生效。')
            )
          ),
          h(Card, { title: '长会话 · 检查点', sub: 'Spark 等滑窗模型默认保留 8 个上下文检查点，长对话滚过窗口时少重算。' },
            (srv.status === 'running')
              ? h('div', { style: S.metricRow },
                  h('div', { style: S.metric }, h('div', { style: S.metricVal }, srvCheckpoints == null ? '—' : String(srvCheckpoints)), h('div', { style: S.metricLab }, '当前上下文检查点')),
                  h('div', { style: S.metric }, h('div', { style: S.metricVal }, srvSliding ? '滑窗' : '普通'), h('div', { style: S.metricLab }, '模型类型')),
                  h('div', { style: S.metric }, h('div', { style: S.metricVal }, srv.ctxCheckpointSource || '—'), h('div', { style: S.metricLab }, '来源')),
                  h('div', { style: S.metric }, h('div', { style: S.metricVal }, '≤150% · 10轮'), h('div', { style: S.metricLab }, '第 10 轮 / 第 2 轮 TTFT'))
                )
              : h('div', { style: S.hint }, '启动模型后显示本次实际使用的检查点数。'),
            h('div', { style: Object.assign({}, S.hint, { marginTop: 8 }) },
              '检查点只对滑窗模型有意义；普通模型显示 0 或不追加参数。' +
              (srv.status === 'running' ? ' 这是启动参数，/props 不上报实时个数；修改后重启生效。' : '')
            )
          ),
          h(Card, { title: '运行情况', sub: '最近请求等待了多久、回答有多快、有没有失败。' },
            (snap.budget && snap.budget.total) ? h('div', { style: Object.assign({}, S.hint, { marginBottom: 8, color: snap.budget.level === 'bad' || snap.budget.level === 'over' ? BAD : snap.budget.level === 'watch' ? WARN : SUB }) }, snap.budget.label) : null,
            h('div', { style: S.metricRow },
              h('div', { style: S.metric }, h('div', { style: S.metricVal }, ((snap.gateway && snap.gateway.metrics && snap.gateway.metrics.avgTtftMs) || 0) + ' ms'), h('div', { style: S.metricLab }, '平均等第一句')),
              h('div', { style: S.metric }, h('div', { style: S.metricVal }, ((snap.gateway && snap.gateway.metrics && snap.gateway.metrics.avgTokensPerSec) || 0) + ' 字/秒'), h('div', { style: S.metricLab }, '平均回答速度')),
              h('div', { style: S.metric }, h('div', { style: S.metricVal }, ((snap.gateway && snap.gateway.metrics && snap.gateway.metrics.failureRatePct) || 0) + '%'), h('div', { style: S.metricLab }, '失败率 · 共 ' + ((snap.gateway && snap.gateway.metrics && snap.gateway.metrics.total) || 0) + ' 次')),
              h('div', { style: S.metric }, h('div', { style: S.metricVal }, ((snap.gateway && snap.gateway.queue && snap.gateway.queue.waiting) || 0) + ' / ' + ((snap.gateway && snap.gateway.queue && snap.gateway.queue.running) || 0)), h('div', { style: S.metricLab }, '排队 / 进行中 · 最多同时 ' + ((snap.gateway && snap.gateway.maxConcurrent) || 1))
            ),
            h('div', { style: S.hint }, '缓存命中 ' + ((snap.gateway && snap.gateway.metrics && snap.gateway.metrics.cacheRatePct) || 0) + '% · 活跃请求 ' + ((snap.gateway && snap.gateway.metrics && snap.gateway.metrics.active) || 0)),
            (function () {
              var lc = snap.gateway && snap.gateway.lastCompaction
              if (!lc || !lc.system) return h('div', { style: { marginTop: 8, fontSize: 11, color: MUTED } }, '发出一次请求后，这里会显示 system / history / tool 三段占用。')
              var defs = [['system', '系统提示', BRAND], ['history', '历史对话', TEAL], ['tool', '工具结果', WARN]]
              return h('div', { style: { marginTop: 10 } },
                h('div', { style: { fontSize: 11.5, color: SUB, marginBottom: 6 } }, '最近一次请求 · 三段占用（压缩后 / 预算）'),
                defs.map(function (d) {
                  var s = lc[d[0]] || {}
                  var budget = Number(s.budget) || 0
                  var after = Number(s.afterChars) || 0
                  var pct = budget > 0 ? Math.min(100, Math.round((after / budget) * 100)) : 0
                  var over = budget > 0 && after > budget
                  return h('div', { key: d[0], style: { marginBottom: 5 } },
                    h('div', { style: { display: 'flex', justifyContent: 'space-between', fontSize: 11, color: SUB, gap: 8 } },
                      h('span', null, d[1]),
                      h('span', null, after + ' / ' + budget + ' 字 · ' + (over ? '仍超预算' : '占用 ' + pct + '%') + (s.compacted ? ' · 已压 ' + Math.round((1 - (Number(s.ratio) || 1)) * 100) + '%' : ''))
                    ),
                    h('div', { style: S.progressOuter },
                      h('div', { style: { height: '100%', width: pct + '%', background: over ? BAD : d[2], borderRadius: 999 } })
                    ))
                })
              )
            }())
          ),
          h(Card, { title: '压缩历史', sub: '最近 5 次压缩前后的字数与丢了哪段；不保存消息正文。' },
            (snap.compactLog && snap.compactLog.length)
              ? snap.compactLog.slice(0, 5).map(function (row, i) {
                return h('div', { key: row.at + i, style: { padding: '6px 0', borderBottom: '1px solid ' + LINE_SOFT, fontSize: 11.5, color: SUB } },
                  h('span', { style: { color: C.text, fontWeight: 600 } }, new Date(row.at).toLocaleTimeString()),
                  ' · ' + fmtTokens(row.beforeChars) + ' → ' + fmtTokens(row.afterChars) + ' 字（保留 ' + (row.keptPct || 100) + '%）'
                  + (row.droppedSegments && row.droppedSegments.length ? ' · 压缩：' + row.droppedSegments.join(' / ') : '')
                )
              })
              : h('div', { style: S.hint }, '还没有压缩记录；长对话触发压缩后会出现在这里。')
          ),
          h('div', { style: S.row },
            h('button', { type: 'button', style: S.btn, onClick: function () { run({ action: 'detect' }, '硬件已重新检测').catch(function () {}) } }, h(Icon, { name: 'refresh', size: 13 }), ' 重新检测硬件'),
            h('span', { style: S.hint }, '运行时与显卡接口已内置，不需要单独安装 CUDA / Vulkan；检测到可用显卡会自动启用。')
          ),
          h(Card, { title: '运行引擎选择', sub: (rt.stratum && rt.stratum.installed) ? 'Stratum 已检测到：' + rt.stratum.exe : 'Stratum 未检测到；可填写 stratum-server.exe 路径，或把构建产物放到插件 assets/runtime/stratum/win-x64。' },
            h('div', { style: S.row },
              h(Field, { label: '使用哪种引擎' },
                h('select', { style: S.select, value: form.engine, onChange: function (e) { set('engine', e.target.value) } },
                  h('option', { value: 'llamacpp' }, '常规模式（推荐）'),
                  h('option', { value: 'diskinfer' }, '硬盘直读（超大模型）'),
                  h('option', { value: 'stratum' }, 'Stratum（分层 GGUF）')
                )
              ),
              form.engine === 'stratum'
                ? h(Field, { label: 'Stratum 程序路径' },
                    h('input', { style: S.input, value: form.stratumPath, onChange: function (e) { set('stratumPath', e.target.value) }, placeholder: (rt.stratum && rt.stratum.exe) || '留空自动查找' })
                  )
                : h(Field, { label: '直读引擎程序路径' },
                    h('input', { style: S.input, value: form.diskinferPath, onChange: function (e) { set('diskinferPath', e.target.value) }, placeholder: (rt.disk && rt.disk.exe) || '留空自动查找' })
                  )
            ),
            h('div', { style: Object.assign({}, S.hint, { marginTop: -2 }) }, form.engine === 'stratum'
              ? 'Stratum 按张量重要性把模型分到显存 / 内存 / 磁盘，服务仍是 OpenAI 兼容接口。它没有 /props，面板里的上下文以启动时 -c 为准；工具调用走文本桥。'
              : '硬盘直读不会把整个模型塞进内存，只把当前计算需要的一小部分读进来。适合内存装不下的超大模型，但速度受硬盘影响。'),
            form.engine === 'diskinfer' ? h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(220px,1fr))', gap: 9, marginTop: 9 } },
              h(Field, { label: '临时内存（MB，0=自动）' },
                h('input', { style: S.input, type: 'number', min: 0, step: 128, value: form.diskArenaMiB, onChange: function (e) { set('diskArenaMiB', e.target.value) } })
              ),
              h(Field, { label: '最多记住多少内容' },
                h('input', { style: S.input, type: 'number', min: 2048, max: 1048576, step: 2048, value: form.diskMaxCtx, onChange: function (e) { set('diskMaxCtx', e.target.value) } })
              ),
              h(Field, { label: '只读需要的专家（MoE）' },
                h(Toggle, { on: form.diskMoe, onChange: function (v) { set('diskMoe', v) } }),
                h('span', { style: S.hint }, form.diskMoe ? '只读取本轮用到的专家，Qwen4 这类模型建议开启' : '关闭后每层都要读全部专家，会非常慢')
              )
            ) : null,
            h('div', { style: Object.assign({}, S.row, { marginTop: 10 }) },
              h('button', { type: 'button', style: S.btnMain, onClick: function () { saveEngine(false) } }, '保存引擎设置'),
              h('button', { type: 'button', style: S.btn, onClick: function () { saveEngine(true) } }, '保存并重启当前模型'),
              h('span', { style: S.hint }, (form.engine === 'diskinfer')
                ? (rt.disk && rt.disk.installed ? '当前使用硬盘直读；重启后生效。' : '路径不可用，请先填写直读引擎程序路径。')
                : form.engine === 'stratum'
                  ? (rt.stratum && rt.stratum.installed ? '当前使用 Stratum；重启后生效。' : '路径不可用，请先填写 stratum-server.exe 路径。')
                  : '当前使用常规模式；切换引擎后重启生效。')
            )
          ),
          h(Card, { title: '本地运行引擎', sub: rt.installed ? '已内置：' + (rt.version || 'b12606') + ' · ' + (rt.build || 'cpu') : '内置引擎缺失' },
            h('div', { style: S.hint }, '插件自带 CPU 和显卡两套运行引擎，不用另外下载。有可用显卡会自动用显卡，没有就用 CPU。'),
            h('div', { style: Object.assign({}, S.row, { marginTop: 8 }) },
              h('input', { style: S.input, value: form.path, onChange: function (e) { set('path', e.target.value) }, placeholder: '可选：手动指定本地引擎程序路径（留空用内置）' }),
              h('button', { type: 'button', style: S.btn, onClick: function () { save() } }, '保存自定义路径')
            ),
            h('div', { style: Object.assign({}, S.hint, { marginTop: 6 }) }, rt.installed ? '当前：' + rt.exe : '请重新安装带运行时的完整包。')
          ),
          h(Card, { title: '高级加载参数', sub: '平时不用改；保存后需要重启模型才生效。' },
            h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(220px,1fr))', gap: 9 } },
              h(Field, { label: '使用多少线程' }, h('input', { style: S.input, type: 'number', min: 0, value: form.threads, onChange: function (e) { set('threads', e.target.value) } })),
              h(Field, { label: '放多少层到显卡（-1=自动）' }, h('input', { style: S.input, type: 'number', min: -1, value: form.ngl, onChange: function (e) { set('ngl', e.target.value) } })),
              h(Field, { label: '一次记住多少内容' }, h('input', { style: S.input, type: 'number', min: 512, step: 512, value: form.ctx, onChange: function (e) { set('ctx', e.target.value) } })),
              h(Field, { label: '每批处理多少' }, h('input', { style: S.input, type: 'number', min: 32, value: form.batch, onChange: function (e) { set('batch', e.target.value) } })),
              h(Field, { label: '小批处理多少' }, h('input', { style: S.input, type: 'number', min: 16, value: form.ubatch, onChange: function (e) { set('ubatch', e.target.value) } })),
              h(Field, { label: '快速注意力（Flash Attention）' },
                h('select', { style: S.select, value: form.flashAttn, onChange: function (e) { set('flashAttn', e.target.value) } },
                  h('option', { value: 'auto' }, '自动'), h('option', { value: 'on' }, '开启'), h('option', { value: 'off' }, '关闭')
                )),
              h(Field, { label: '对话缓存压缩' },
                h('select', { style: S.select, value: form.kvCache, onChange: function (e) { set('kvCache', e.target.value) } },
                  h('option', { value: 'f16' }, '不压缩（默认，质量最好）'), h('option', { value: 'q8_0' }, '轻压缩（省内存）'), h('option', { value: 'q4_0' }, '强压缩（更省内存）')
                ))
            ),
            h('div', { style: S.divider }),
            h('div', { style: Object.assign({}, S.row, { justifyContent: 'space-between' }) },
              h('div', null, h('div', { style: { fontSize: 12.5, fontWeight: 620 } }, '自动分配显存、内存和硬盘'), h('div', { style: S.hint }, '能放显卡的层放显卡，放不下的留内存，内存也不够才从硬盘读。')),
              h(Toggle, { on: form.tiered, onChange: function (v) { set('tiered', v) } })
            ),
            h('div', { style: Object.assign({}, S.row, { justifyContent: 'space-between' }) },
              h('div', null, h('div', { style: { fontSize: 12.5, fontWeight: 620 } }, '内存不够时从硬盘读'), h('div', { style: S.hint }, '让比内存更大的模型也能跑，但第一次回答会明显慢。')),
              h(Toggle, { on: form.mmap, onChange: function (v) { set('mmap', v) } })
            ),
            h('div', { style: Object.assign({}, S.row, { justifyContent: 'space-between' }) },
              h('div', null, h('div', { style: { fontSize: 12.5, fontWeight: 620 } }, '锁定内存，防止被换到硬盘'), h('div', { style: S.hint }, '内存充足时可以开；内存紧张不建议。')),
              h(Toggle, { on: form.mlock, onChange: function (v) { set('mlock', v) } })
            ),
            h('div', { style: Object.assign({}, S.row, { justifyContent: 'space-between' }) },
              h('div', null, h('div', { style: { fontSize: 12.5, fontWeight: 620 } }, '启动后先热身'), h('div', { style: S.hint }, '启动时先空跑一次，第一句回答会更快。')),
              h(Toggle, { on: form.warmup, onChange: function (v) { set('warmup', v) } })
            ),
            h(Field, { label: '额外参数（了解再填）' }, h('input', { style: S.input, value: form.extraArgs, onChange: function (e) { set('extraArgs', e.target.value) }, placeholder: '例如 --no-kv-offload --prio 2' })),
            h('div', { style: S.row },
              h('button', { type: 'button', style: S.btnMain, onClick: function () { save() } }, '保存参数'),
              h('button', { type: 'button', style: S.btn, onClick: lowMem }, '一键省内存'),
              h('button', { type: 'button', style: S.btn, onClick: function () { run({ action: 'restart', modelId: snap.runtime.server.modelId || (snap.models[0] && snap.models[0].modelId) }, '已重启服务').catch(function () {}) } }, '重启模型')
            )
          ),
          h(Card, { title: '内存不够怎么办', sub: '不用额外装驱动；把对话长度调小、缓存压缩、分批处理即可。' },
            h('div', { style: S.hint },
              '“一键省内存”会把一次记住的内容降到 2048、压缩对话缓存，并把批处理调小。',
              '这样 16GB 内存也能加载 20GB 左右的模型，但速度受硬盘影响，第一次回答会明显慢。'
            )
          )
        )
      )
      )
    }

    // 浅蓝色生成等待卡：生图/生视频排队时用，和截图同结构但换成蓝色系。
    function MediaWaitingCard(props) {
      var pct = Math.max(0, Math.min(100, Number(props.percent) || 0))
      var label = props.label || '正在生成'
      var mode = props.mode === 'video' ? 'video' : 'image'
      var css = '@keyframes dsl-wait-sheen{0%{transform:translateX(-120%)}100%{transform:translateX(220%)}}' +
        '@keyframes dsl-wait-float{0%,100%{transform:translateY(0)}50%{transform:translateY(-3px)}}'
      return h('div', { style: { position: 'relative', overflow: 'hidden', border: '1px solid #bfe3ff', borderRadius: 14, padding: '16px 16px 14px', background: 'linear-gradient(135deg,#f7fcff 0%,#e4f4ff 46%,#f3fbff 100%)', display: 'flex', flexDirection: 'column', gap: 10, boxShadow: '0 8px 26px rgba(92,170,235,0.10)' } },
        h('style', null, css),
        h('div', { style: { position: 'absolute', top: 0, bottom: 0, width: '42%', background: 'linear-gradient(90deg,transparent,rgba(255,255,255,0.72),transparent)', animation: 'dsl-wait-sheen 2.6s linear infinite', pointerEvents: 'none' } }),
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 12, position: 'relative' } },
          h('div', { style: { width: 52, height: 52, borderRadius: 15, background: '#fff', border: '1px solid #d6eeff', display: 'flex', alignItems: 'center', justifyContent: 'center', animation: 'dsl-wait-float 2.4s ease-in-out infinite', boxShadow: '0 7px 18px rgba(90,170,255,0.16)' } },
            h(Icon, { name: mode, size: 25, style: { color: '#4fa8f5' } })
          ),
          h('div', { style: { flex: '1 1 auto', minWidth: 0 } },
            h('div', { style: { fontSize: 12.5, fontWeight: 650, color: '#245b82' } }, props.model || (mode === 'video' ? '本地视频模型' : '本地生图模型')),
            h('div', { style: { fontSize: 11.5, color: '#5b8bab', marginTop: 3 } }, label + (pct < 100 ? '，请稍候…' : '，完成'))
          ),
          h('div', { style: { fontSize: 15, fontWeight: 700, color: '#3f9be8', fontVariantNumeric: 'tabular-nums' } }, Math.round(pct) + '%')
        ),
        h('div', { style: { height: 6, borderRadius: 999, background: 'rgba(129,199,255,0.24)', overflow: 'hidden', position: 'relative' } },
          h('div', { style: { height: '100%', width: pct + '%', borderRadius: 999, background: 'linear-gradient(90deg,#9ad4ff,#57aef7)', transition: 'width .35s ease' } })
        ),
        props.hint ? h('div', { style: { fontSize: 10.5, color: '#6b96b3', lineHeight: 1.55 } }, props.hint) : null
      )
    }

    function ApiServicePage(props) {
      var snap = props.snap
      var run = props.run
      var go = props.go
      var api = snap.apiService || {}
      var cfg = snap.config.apiService || {}
      var [enabled, setEnabled] = React.useState(Boolean(cfg.enabled))
      var [port, setPort] = React.useState(String(api.configuredPort || cfg.port || 18082))
      var [allowLan, setAllowLan] = React.useState(cfg.allowLan !== false)
      var [requireKey, setRequireKey] = React.useState(cfg.requireKey !== false)
      var [key, setKey] = React.useState('')
      var [keyNote, setKeyNote] = React.useState('')
      var [showKey, setShowKey] = React.useState(false)
      var [usage, setUsage] = React.useState(null)
      var [busy, setBusy] = React.useState(false)
      var [dailyQuota, setDailyQuota] = React.useState(String(cfg.dailyQuota || 0))
      var [monthlyQuota, setMonthlyQuota] = React.useState(String(cfg.monthlyQuota || 0))
      var [ratePerSec, setRatePerSec] = React.useState(String(cfg.ratePerSec || 0))
      var [maxConcurrent, setMaxConcurrent] = React.useState(String(cfg.maxConcurrent || 2))
      var [ipWhitelist, setIpWhitelist] = React.useState(String(cfg.ipWhitelist || ''))
      var [cors, setCors] = React.useState(String(cfg.cors || '*'))
      var [httpsOn, setHttpsOn] = React.useState(Boolean(cfg.https))
      var [keyName, setKeyName] = React.useState('')
      var [keyScopes, setKeyScopes] = React.useState('chat,images,audio,admin')
      var [keyQuota, setKeyQuota] = React.useState('0')
      var [logs, setLogs] = React.useState(api.requestLogs || [])
      var ips = api.lanIPs && api.lanIPs.length ? api.lanIPs : ['<本机局域网IP>']
      var scheme = httpsOn || api.https ? 'https' : 'http'
      var openaiURL = scheme + '://' + ips[0] + ':' + (api.port || port) + '/v1'
      var ollamaURL = scheme + '://' + ips[0] + ':' + (api.port || port)
      var keys = api.keys || []
      React.useEffect(function () {
        run({ action: 'apiUsage' }).then(function (r) { if (r && r.usage) setUsage(r.usage) }).catch(function () {})
      }, [api.running])
      function save() {
        setBusy(true)
        var patch = { apiService: { enabled: enabled, port: Number(port) || 18082, allowLan: allowLan, requireKey: requireKey, dailyQuota: Number(dailyQuota) || 0, monthlyQuota: Number(monthlyQuota) || 0, ratePerSec: Number(ratePerSec) || 0, maxConcurrent: Number(maxConcurrent) || 2, ipWhitelist: ipWhitelist, cors: cors, https: httpsOn } }
        if (key.trim()) patch.apiService.apiKey = key.trim()
        run({ action: 'patch', patch: patch }, enabled ? 'API 服务已保存并启动' : 'API 配置已保存').then(function () {
          setKey('')
          setKeyNote(key.trim() ? 'Key 已保存为哈希，配置里不再保留明文。' : '')
        }).catch(function () {}).finally(function () { setBusy(false) })
      }
      function toggleRun(on) {
        setBusy(true)
        run({ action: on ? 'apiServiceStart' : 'apiServiceStop' }, on ? 'API 服务已启动' : 'API 服务已停止').then(function (r) {
          if (r && r.apiService) setEnabled(Boolean(r.apiService.enabled))
        }).catch(function () {}).finally(function () { setBusy(false) })
      }
      function revealKey() {
        if (key && showKey) { setShowKey(false); return }
        setBusy(true)
        run({ action: 'apiServiceKey' }).then(function (r) {
          var revealed = (r && r.key) || ''
          setKey(revealed)
          setShowKey(true)
          setKeyNote(api.apiKeyMasked
            ? '已保存的 Key 只以哈希形式存在，不能再次显示；要换 Key 请点“随机生成”。'
            : '当前还没有 Key；点“随机生成”生成一个，明文只显示这一次。')
        }).catch(function () {}).finally(function () { setBusy(false) })
      }
      function makeKey() {
        setBusy(true)
        run({ action: 'apiServiceNewKey' }, '已生成新的 API Key').then(function (r) {
          setKey((r && r.key) || '')
          setShowKey(true)
          setKeyNote('新 Key 只显示这一次，请现在复制；关闭页面后只能重新生成。')
        }).catch(function () {}).finally(function () { setBusy(false) })
      }
      function createScopedKey() {
        var scopes = keyScopes.split(',').map(function (x) { return x.trim() }).filter(Boolean)
        if (!scopes.length) { setKeyNote('至少选择一个权限：chat/images/audio/admin'); return }
        setBusy(true)
        run({ action: 'apiServiceCreateKey', name: keyName || '新 Key', scopes: scopes, quota: Number(keyQuota) || 0 }, '已生成受限 Key').then(function (r) {
          setKey((r && r.key) || '')
          setShowKey(true)
          setKeyNote('新 Key 只显示这一次；权限：' + scopes.join(' / '))
        }).catch(function () {}).finally(function () { setBusy(false) })
      }
      function revokeKey(id) {
        if (!window.confirm('吊销这个 Key？吊销后使用它的客户端会立即 401。')) return
        setBusy(true)
        run({ action: 'apiServiceRevokeKey', id: id }, 'Key 已吊销').then(function () {}).catch(function () {}).finally(function () { setBusy(false) })
      }
      function rotateKey(id) {
        if (!window.confirm('轮换这个 Key？旧 Key 会保留 24 小时过渡，然后自动过期。')) return
        setBusy(true)
        run({ action: 'apiServiceRotateKey', id: id, graceHours: 24 }, '已生成轮换 Key，旧 Key 24 小时后失效').then(function (r) {
          setKey((r && r.key) || '')
          setShowKey(true)
          setKeyNote('轮换 Key 只显示这一次；旧 Key 24 小时内仍可用。')
        }).catch(function () {}).finally(function () { setBusy(false) })
      }
      function refreshLogs() {
        run({ action: 'apiServiceLogs', limit: 50 }).then(function (r) {
          setLogs((r && r.logs) || [])
        }).catch(function () {})
      }
      function toggleHttps() {
        setBusy(true)
        run({ action: 'apiServiceHttps', enabled: !httpsOn }, !httpsOn ? 'HTTPS 已开启（自签证书）' : 'HTTPS 已关闭').then(function (r) {
          if (r && r.apiService) setHttpsOn(Boolean(r.apiService.https))
        }).catch(function () {}).finally(function () { setBusy(false) })
      }
      return h('div', null,
        h(SubHeader, { title: '手机/其他软件连接', sub: '让手机或其他软件通过 Wi‑Fi 使用这台电脑上的模型。', onBack: function () { go('root') } }),
        h('div', { style: { display: 'flex', flexDirection: 'column', gap: 12 } },
          h(Card, { title: '连接服务', extra: h(Badge, { color: api.running ? GOOD : api.enabled ? WARN : BAD, bg: api.running ? tint(C.success,10) : 'transparent' }, api.running ? '已运行' : api.enabled ? '已开启 · 未运行' : '未开启') },
            h('div', { style: S.metricRow },
              h('div', { style: S.metric }, h('div', { style: S.metricVal }, api.running ? (api.port || '—') : '—'), h('div', { style: S.metricLab }, '端口号')),
              h('div', { style: S.metric }, h('div', { style: S.metricVal }, api.host || '—'), h('div', { style: S.metricLab }, '允许访问的地址')),
              h('div', { style: S.metric }, h('div', { style: S.metricVal }, api.requests || 0), h('div', { style: S.metricLab }, '累计请求')),
              h('div', { style: S.metric }, h('div', { style: S.metricVal }, '通用'), h('div', { style: S.metricLab }, '兼容常见 AI 软件'))
            ),
            api.error ? h('div', { style: { color: BAD, fontSize: 11.5 } }, api.error) : null,
            h('div', { style: S.row },
              h('button', { type: 'button', style: S.btnMain, disabled: busy || api.running, onClick: function () { toggleRun(true) } }, h(Icon, { name: 'play', size: 12 }), ' 开启'),
              h('button', { type: 'button', style: S.btn, disabled: busy || !api.running, onClick: function () { toggleRun(false) } }, h(Icon, { name: 'stop', size: 12 }), ' 关闭'),
              h('button', { type: 'button', style: S.btn, disabled: busy, onClick: function () { setBusy(true); run({ action: 'apiServiceRestart' }, '连接服务已重启').catch(function () {}).finally(function () { setBusy(false) }) } }, h(Icon, { name: 'refresh', size: 12 }), ' 重启')
            )
          ),
          h(Card, { title: '最近使用情况', sub: '只记录调用次数和密钥，不保存聊天内容；刷新页面时重新读取。' },
            usage ? h('div', { style: S.hint }, '今天 ' + usage.today.total + ' 次 · 被拒绝 ' + usage.today.rejected + ' 次 · 正在处理 ' + usage.activeRequests + ' 个 · 最近一次 ' + (usage.lastRequestAt || '—') + '\n' + (usage.today.keys || []).map(function (k) { return k.key + '：' + k.count + ' 次' }).join('；') + '\n最近 7 天：' + (usage.days || []).map(function (d) { return d.day + ' ' + d.total + ' 次' }).join(' / ')) : h('div', { style: S.hint }, '正在读取…'),
            h('button', { type: 'button', style: S.btnGhost, onClick: function () { run({ action: 'apiUsage' }).then(function (r) { if (r && r.usage) setUsage(r.usage) }).catch(function () {}) } }, '刷新')
          ),
          h(Card, { title: '给常见 AI 软件用（OpenAI 格式）', sub: '在软件里填下面的地址即可；模型名称可以在启动后从模型列表里选。' },
            h('div', { style: S.code }, '地址（Base URL）：' + (api.running ? openaiURL : '(开启后显示)')),
            h('div', { style: S.row },
              h('button', { type: 'button', style: S.btn, onClick: function () { copyText(api.running ? openaiURL : '') } }, '复制地址'),
              h('span', { style: S.hint }, '访问密钥填：Bearer <你的密钥>')
            )
          ),
          h(Card, { title: '给 Ollama 客户端用', sub: '如果你用的软件要求填 Ollama 地址，填下面这个。' },
            h('div', { style: S.code }, 'Ollama 地址：' + (api.running ? ollamaURL : '(开启后显示)')),
            h('div', { style: S.row },
              h('button', { type: 'button', style: S.btn, onClick: function () { copyText(api.running ? ollamaURL : '') } }, '复制地址')
            )
          ),
          h(Card, { title: '安全与配额', sub: '这些限制只影响外部连接；Harness 自己走内部网关，不受影响。' },
            h('div', { style: S.grid2 },
              h(Field, { label: '每日请求上限（0=不限）' }, h('input', { style: S.input, type: 'number', min: 0, value: dailyQuota, onChange: function (e) { setDailyQuota(e.target.value) } })),
              h(Field, { label: '每月请求上限（0=不限）' }, h('input', { style: S.input, type: 'number', min: 0, value: monthlyQuota, onChange: function (e) { setMonthlyQuota(e.target.value) } })),
              h(Field, { label: '每秒请求上限（0=不限）' }, h('input', { style: S.input, type: 'number', min: 0, step: '0.1', value: ratePerSec, onChange: function (e) { setRatePerSec(e.target.value) } })),
              h(Field, { label: '同时处理请求数' }, h('input', { style: S.input, type: 'number', min: 1, max: 16, value: maxConcurrent, onChange: function (e) { setMaxConcurrent(e.target.value) } })),
              h(Field, { label: 'IP 白名单（CIDR，逗号分隔）' }, h('input', { style: S.input, value: ipWhitelist, placeholder: '例如 192.168.1.0/24；留空不限制', onChange: function (e) { setIpWhitelist(e.target.value) } })),
              h(Field, { label: 'CORS 来源' }, h('input', { style: S.input, value: cors, placeholder: '* 或 https://example.com', onChange: function (e) { setCors(e.target.value) } }))
            ),
            h('div', { style: Object.assign({}, S.row, { justifyContent: 'space-between' }) },
              h('div', null, h('div', { style: { fontSize: 12.5, fontWeight: 620 } }, 'HTTPS（自签证书）'), h('div', { style: S.hint }, '开启后地址变成 https；浏览器会提示证书不受信任，接受后可用。')),
              h('button', { type: 'button', style: S.btn, disabled: busy, onClick: toggleHttps }, httpsOn ? '关闭 HTTPS' : '生成并开启')
            ),
            h('div', { style: S.hint }, '保存上面的端口、配额、限流和白名单需要点「保存并应用」；HTTPS 开关会立即重启服务。')
          ),
          h(Card, { title: 'API Key 列表', sub: '每把 Key 可以单独设权限、模型白名单和配额；明文只在生成时显示一次。' },
            keys.length ? keys.map(function (k) {
              return h('div', { key: k.id, style: Object.assign({}, S.row, { alignItems: 'flex-start', borderTop: '1px solid ' + C.borderSoft, paddingTop: 8 }) },
                h('div', { style: { flex: 1, minWidth: 0 } },
                  h('div', { style: { fontSize: 12.5, fontWeight: 650 } }, (k.name || 'Key') + ' · ' + (k.mask || k.prefix || '')),
                  h('div', { style: S.hint }, '权限 ' + ((k.scopes || []).join('/') || '—') + ' · 今日 ' + (k.requestsToday || 0) + ' 次' + (k.quota ? ' · 日限额 ' + k.quota : '') + (k.expiresAt ? ' · 到期 ' + k.expiresAt.slice(0, 10) : '') + (k.enabled === false ? ' · 已禁用' : '')),
                  h('div', { style: S.row },
                    h('button', { type: 'button', style: S.btnGhost, disabled: busy, onClick: function () { copyText(k.id) } }, '复制 ID'),
                    h('button', { type: 'button', style: S.btnGhost, disabled: busy, onClick: function () { rotateKey(k.id) } }, '轮换'),
                    h('button', { type: 'button', style: S.btnGhost, disabled: busy, onClick: function () { revokeKey(k.id) } }, '吊销')
                  )
                ),
                h(Badge, { color: k.enabled === false ? BAD : GOOD, bg: tint(k.enabled === false ? C.danger : C.success, 10) }, k.enabled === false ? '停用' : '有效')
              )
            }) : h('div', { style: S.hint }, '还没有独立 Key；点「随机生成」或下面创建一把受限 Key。'),
            h('div', { style: S.row },
              h('input', { style: Object.assign({}, S.input, { flex: 1 }), placeholder: 'Key 名称（例如 手机只读）', value: keyName, onChange: function (e) { setKeyName(e.target.value) } }),
              h('input', { style: Object.assign({}, S.input, { width: 160 }), placeholder: 'chat,images,audio,admin', value: keyScopes, onChange: function (e) { setKeyScopes(e.target.value) } }),
              h('input', { style: Object.assign({}, S.input, { width: 80 }), type: 'number', min: 0, placeholder: '日限额', value: keyQuota, onChange: function (e) { setKeyQuota(e.target.value) } }),
              h('button', { type: 'button', style: S.btnMain, disabled: busy, onClick: createScopedKey }, '创建受限 Key')
            )
          ),
          h(Card, { title: '请求日志与审计', sub: '只记录路径、状态、耗时和 Key ID；不保存请求正文。' },
            h('div', { style: S.row },
              h('button', { type: 'button', style: S.btnGhost, disabled: busy, onClick: refreshLogs }, '刷新日志'),
              h('span', { style: S.hint }, '最近 ' + logs.length + ' 条')
            ),
            logs.length ? logs.slice(0, 12).map(function (l, i) {
              return h('div', { key: (l.id || '') + i, style: { fontFamily: 'ui-monospace,monospace', fontSize: 11, padding: '5px 0', borderTop: '1px solid ' + C.borderSoft } },
                (l.at || '').slice(11, 19) + '  ' + l.method + ' ' + l.path + '  ' + l.status + '  ' + (l.ms || 0) + 'ms' + (l.keyId ? '  ' + l.keyId : '') + (l.error ? '  ' + String(l.error).slice(0, 80) : '')
              )
            }) : h('div', { style: S.hint }, '还没有请求日志。')
          ),
          h(Card, { title: '连接设置', sub: '端口被占用时会自动往后找；局域网访问需要 Windows 防火墙放行。' },
            h('div', { style: Object.assign({}, S.row, { justifyContent: 'space-between' }) },
              h('div', null, h('div', { style: { fontSize: 12.5, fontWeight: 620 } }, '开启连接服务'), h('div', { style: S.hint }, '关闭后端口立即释放，不影响 Harness 自己使用模型。')),
              h(Toggle, { on: enabled, onChange: setEnabled })
            ),
            h('div', { style: Object.assign({}, S.row, { justifyContent: 'space-between' }) },
              h('div', null, h('div', { style: { fontSize: 12.5, fontWeight: 620 } }, '允许同一 Wi‑Fi 的设备访问'), h('div', { style: S.hint }, '关闭时只有这台电脑自己能用。')),
              h(Toggle, { on: allowLan, onChange: setAllowLan })
            ),
            h('div', { style: Object.assign({}, S.row, { justifyContent: 'space-between' }) },
              h('div', null, h('div', { style: { fontSize: 12.5, fontWeight: 620 } }, '必须输入访问密钥'), h('div', { style: S.hint }, '建议保持开启；关闭后同一局域网内任何人都能调用。')),
              h(Toggle, { on: requireKey, onChange: setRequireKey })
            ),
            h(Field, { label: '端口号' },
              h('input', { style: S.input, type: 'number', min: 1024, max: 65535, value: port, onChange: function (e) { setPort(e.target.value) } }),
              h('span', { style: S.hint }, '默认 18082')
            ),
            h(Field, { label: '访问密钥' },
              h('input', { style: S.input, type: showKey ? 'text' : 'password', value: key, onChange: function (e) { setKey(e.target.value) }, placeholder: api.apiKeyMasked ? '已保存 ' + api.apiKeyMasked + '；点查看或输入新值' : 'api-...' }),
              h('button', { type: 'button', style: S.btn, disabled: busy, onClick: revealKey }, showKey ? '隐藏' : '查看'),
              h('button', { type: 'button', style: S.btn, disabled: busy, onClick: function () { if (key) copyText(key) } }, '复制'),
              h('button', { type: 'button', style: S.btn, disabled: busy, onClick: makeKey }, '随机生成'),
              keyNote ? h('div', { style: S.hint }, keyNote) : null
            ),
            h('div', { style: S.row },
              h('button', { type: 'button', style: S.btnMain, disabled: busy, onClick: save }, busy ? '保存中…' : '保存并应用'),
              h('span', { style: S.hint }, '保存会重启连接服务；正在进行的请求会被断开。')
            )
          ),
          h(Card, { title: '这台电脑的局域网地址', sub: '手机和电脑要连在同一个 Wi‑Fi。' },
            ips.map(function (ip) {
              return h('div', { key: ip, style: S.code }, scheme + '://' + ip + ':' + (api.port || port) + '  ·  OpenAI 加 /v1')
            }),
            h('div', { style: S.hint }, 'Windows 防火墙首次监听时可能弹窗，请允许专用网络访问，否则局域网设备连不上。')
          )
        )
      )
    }

    var RECIPE_ACCENT = {
      poster: '#3b6cf6', product: '#0b9a8a', photo: '#d0733a', illustration: '#8b5cf6',
      '3d': '#c2418d', knowledge: '#0e7490', comic: '#b45309', motion: '#4f46e5',
    }
    var RECIPE_NAME = {
      poster: '海报', product: '产品', photo: '照片改造', illustration: '插画',
      '3d': '3D / 手办', knowledge: '知识图解', comic: '漫画', motion: '动图 / 视频',
    }
    function MediaApiCard(props) {
      var snap = props.snap
      var run = props.run
      var api = (snap.media && snap.media.engine && snap.media.engine.api) || (snap.media && snap.media.api) || {}
      var saved = (snap.config && snap.config.media && snap.config.media.api) || {}
      var [enabled, setEnabled] = React.useState(Boolean(saved.enabled))
      var [baseURL, setBaseURL] = React.useState(saved.baseURL || '')
      var [key, setKey] = React.useState('')
      var [imageModel, setImageModel] = React.useState(saved.imageModel || '')
      var [videoModel, setVideoModel] = React.useState(saved.videoModel || '')
      var [imageSize, setImageSize] = React.useState(saved.imageSize || '1024x1024')
      var [videoSize, setVideoSize] = React.useState(saved.videoSize || '1280x720')
      var [videoSeconds, setVideoSeconds] = React.useState(String(saved.videoSeconds || 5))
      var [busy, setBusy] = React.useState(false)
      var [msg, setMsg] = React.useState('')
      var [models, setModels] = React.useState(api.models || [])
      function configPatch() {
        var patch = {
          enabled: enabled,
          baseURL: baseURL.trim(),
          imageModel: imageModel.trim(),
          videoModel: videoModel.trim(),
          imageSize: imageSize,
          videoSize: videoSize,
          videoSeconds: Number(videoSeconds) || 5,
        }
        // 留空表示保留已保存的密钥；只有用户真的输入了新值才覆盖。
        if (key.trim()) patch.apiKey = key.trim()
        return patch
      }
      function save() {
        setBusy(true)
        setMsg('')
        return run({ action: 'patch', patch: { media: { api: configPatch() } } }, '云端媒体设置已保存')
          .then(function () { setKey(''); setMsg('已保存；下一张图/下一段视频直接生效。') })
          .catch(function (e) { setMsg((e && e.message) || String(e)) })
          .finally(function () { setBusy(false) })
      }
      function test() {
        setBusy(true)
        setMsg('')
        run({ action: 'patch', patch: { media: { api: configPatch() } } }, '云端媒体设置已保存')
          .then(function () { return run({ action: 'mediaApiTest' }) })
          .then(function (r) { setModels((r && r.models) || []); setMsg('连接成功，识别到 ' + ((r && r.count) || 0) + ' 个模型。') })
          .catch(function (e) { setMsg((e && e.message) || String(e)) })
          .finally(function () { setBusy(false) })
      }
      var keyHint = key.trim()
        ? '将保存新密钥'
        : (saved.keySource === 'env' ? '正在使用环境变量 DSH_MEDIA_API_KEY'
          : (saved.keySource === 'config' || saved.apiKeyMasked ? '已保存 ' + (saved.apiKeyMasked || '••••') + '，留空不改' : '未保存密钥'))
      return h(Card, {
        title: '云端媒体 API（可选）',
        sub: '不想在本机跑大模型时，可以接 OpenAI 兼容的生图 / 异步生视频接口。',
        extra: h(Badge, { color: enabled && api.configured ? GOOD : MUTED, bg: enabled && api.configured ? tint(C.success,10) : tint(C.textMuted,10) }, enabled && api.configured ? '已启用' : '未启用'),
      },
        h('div', { style: S.row },
          h(Field, { label: '接口地址', style: { flex: '2 1 300px' } },
            h('input', { style: S.input, value: baseURL, onChange: function (e) { setBaseURL(e.target.value) }, placeholder: 'https://api.openai.com/v1' })
          ),
          h(Field, { label: 'API 密钥', style: { flex: '1 1 220px' } },
            h('input', { style: S.input, type: 'password', value: key, onChange: function (e) { setKey(e.target.value) }, placeholder: keyHint })
          )
        ),
        h('div', { style: S.row },
          h(Field, { label: '生图模型' }, h('input', { style: S.input, value: imageModel, onChange: function (e) { setImageModel(e.target.value) }, placeholder: 'gpt-image-1.5 / doubao-seedream-4-0' })),
          h(Field, { label: '生视频模型' }, h('input', { style: S.input, value: videoModel, onChange: function (e) { setVideoModel(e.target.value) }, placeholder: '留空则只启用图片' }))
        ),
        h('div', { style: S.row },
          h(Field, { label: '默认图片尺寸' },
            h('select', { style: S.select, value: imageSize, onChange: function (e) { setImageSize(e.target.value) } },
              h('option', { value: '1024x1024' }, '1024 × 1024 方形'),
              h('option', { value: '1536x1024' }, '1536 × 1024 横向'),
              h('option', { value: '1024x1536' }, '1024 × 1536 竖版'),
              h('option', { value: '2048x2048' }, '2048 × 2048')
            )
          ),
          h(Field, { label: '默认视频尺寸' },
            h('select', { style: S.select, value: videoSize, onChange: function (e) { setVideoSize(e.target.value) } },
              h('option', { value: '1280x720' }, '1280 × 720 横屏'),
              h('option', { value: '720x1280' }, '720 × 1280 竖屏'),
              h('option', { value: '1024x1024' }, '1024 × 1024 方形'),
              h('option', { value: '1920x1080' }, '1920 × 1080 全高清')
            )
          ),
          h(Field, { label: '默认视频秒数' }, h('input', { style: Object.assign({}, S.input, { width: 78 }), type: 'number', min: 1, max: 30, value: videoSeconds, onChange: function (e) { setVideoSeconds(e.target.value) } }))
        ),
        h('div', { style: S.row },
          h('label', { style: { display: 'flex', gap: 7, alignItems: 'center', fontSize: 12, cursor: 'pointer' } },
            h('input', { type: 'checkbox', checked: enabled, onChange: function (e) { setEnabled(e.target.checked) } }),
            '启用云端媒体（关闭后本地模型照常可用）'
          ),
          h('button', { type: 'button', style: S.btn, disabled: busy, onClick: save }, busy ? '保存中…' : '保存'),
          h('button', { type: 'button', style: S.btnMain, disabled: busy, onClick: test }, '测试连接')
        ),
        h('div', { style: S.hint }, '地址要填到 /v1；密钥也可以放在环境变量 DSH_MEDIA_API_KEY。生视频是通用异步接口：POST /videos 提交，GET /videos/{id} 轮询；不同供应商可用下面的自定义路径适配。'),
        models.length ? h('div', { style: { display: 'flex', gap: 5, flexWrap: 'wrap', marginTop: 6 } },
          models.slice(0, 12).map(function (m) { return h(Badge, { key: m, color: BRAND, bg: tint(C.primary,8) }, m) })
        ) : null,
        msg ? h('div', { style: { fontSize: 11.5, lineHeight: 1.7, color: /失败|错误|HTTP|超时/.test(msg) ? BAD : MUTED } }, msg) : null
      )
    }

    function fillRecipePrompt(recipe, slots) {
      var text = String(recipe.prompt || '')
      ;(recipe.slots || []).forEach(function (s) {
        var v = String(slots && slots[s.key] != null && slots[s.key] !== '' ? slots[s.key] : s.default)
        text = text.split('{{' + s.key + '}}').join(v)
      })
      return text
    }

    function MediaTelaCard(props) {
      var snap = props.snap
      var run = props.run
      var initial = (snap.media && snap.media.engine && snap.media.engine.tela) || {}
      var cfg = (snap.config && snap.config.media && snap.config.media.tela) || {}
      var [path, setPath] = React.useState(initial.path || cfg.path || 'D:\\tela-runtime')
      var [port, setPort] = React.useState(String(initial.port || cfg.port || 8770))
      var [state, setState] = React.useState(initial)
      var [busy, setBusy] = React.useState(false)
      var health = state.health || {}
      var gpu = state.gpu || health.gpu || {}
      function refresh() {
        setBusy(true)
        run({ action: 'mediaTelaStatus' }).then(function (r) { if (r && r.tela) setState(r.tela) }).catch(function () {}).finally(function () { setBusy(false) })
      }
      function save() {
        setBusy(true)
        run({ action: 'patch', patch: { media: { tela: { path: path.trim(), port: Number(port) || 8770, enabled: true } } } }, 'Tela 设置已保存').then(refresh).catch(function () {}).finally(function () { setBusy(false) })
      }
      function start() {
        setBusy(true)
        run({ action: 'mediaTelaStart' }, '正在启动 Tela 服务…').then(function (r) { if (r && r.tela) setState(r.tela) }).catch(function (e) { setState(Object.assign({}, state, { blocked: e && e.message ? e.message : String(e) })) }).finally(function () { setBusy(false) })
      }
      function stop() {
        setBusy(true)
        run({ action: 'mediaTelaStop' }, 'Tela 服务已停止').then(function (r) { if (r && r.tela) setState(r.tela) }).catch(function () {}).finally(function () { setBusy(false) })
      }
      return h(Card, { title: 'Tela 视频运行时（MiniMax-H3）', sub: '外部本地运行时；插件不复制它的引擎和模型。', extra: h(Badge, { color: state.running ? GOOD : MUTED, bg: state.running ? tint(C.success,10) : 'transparent' }, state.running ? '服务在跑' : (state.installed ? '未启动' : '未找到')) },
        h('div', { style: S.row },
          h('input', { style: S.input, value: path, onChange: function (e) { setPath(e.target.value) }, placeholder: 'D:\\tela-runtime' }),
          h('input', { style: Object.assign({}, S.input, { width: 90 }), value: port, onChange: function (e) { setPort(e.target.value) }, placeholder: '8770' })
        ),
        h('div', { style: S.row },
          h('button', { type: 'button', style: S.btnMain, disabled: busy, onClick: save }, '保存路径'),
          h('button', { type: 'button', style: S.btn, disabled: busy, onClick: refresh }, '检查状态'),
          h('button', { type: 'button', style: S.btn, disabled: busy || !state.installed, onClick: start }, '启动服务'),
          h('button', { type: 'button', style: S.btn, disabled: busy || !state.running, onClick: stop }, '停止服务')
        ),
        h('div', { style: S.hint }, state.installed ? ('引擎：' + (state.engineVersion || '未运行') + (gpu.name ? ' · ' + gpu.name + ' ' + (gpu.arch || '') + ' / ' + (gpu.vramTotalMb || '?') + 'MB' : '')) : '没有找到 app/server.py 与 engine/tela.exe；请填写 Tela 目录。'),
        state.blocked ? h('div', { style: { color: BAD, fontSize: 11.5, lineHeight: 1.6, marginTop: 6 } }, state.blocked) : null,
        h('div', { style: Object.assign({}, S.hint, { marginTop: 6 }) }, '注意：Tela 要求 NVIDIA sm_80+。MX 系列和 GTX 10/16 系只能启动、看状态，真实生成会被引擎拒绝；这不是插件可以绕过的限制。')
      )
    }

    function MediaRecipesCard(props) {
      var recipes = props.recipes || []
      var [q, setQ] = React.useState('')
      var [cat, setCat] = React.useState('all')
      var [selected, setSelected] = React.useState(null)
      var [slots, setSlots] = React.useState({})
      var [extra, setExtra] = React.useState('')
      var cats = []
      recipes.forEach(function (r) {
        if (!cats.some(function (c) { return c.id === r.category })) {
          cats.push({ id: r.category, name: r.categoryName || RECIPE_NAME[r.category] || r.category })
        }
      })
      var filtered = recipes.filter(function (r) {
        if (cat !== 'all' && r.category !== cat) return false
        var s = (r.title + ' ' + r.description + ' ' + (r.categoryName || RECIPE_NAME[r.category] || '')).toLowerCase()
        return !q.trim() || s.indexOf(q.trim().toLowerCase()) >= 0
      })
      function choose(r) {
        setSelected(r)
        var next = {}
        ;(r.slots || []).forEach(function (s) { next[s.key] = s.default })
        setSlots(next)
      }
      function apply() {
        if (!selected) return
        var prompt = fillRecipePrompt(selected, slots)
        if (extra.trim()) prompt += '。' + extra.trim()
        props.onApply(selected, prompt, slots, extra.trim())
        setSelected(null)
        setExtra('')
      }
      return h(Card, {
        title: '玩法 · 40 个内置模板',
        sub: '挑一个试过效果的提示词，填两三个空，就能套到上面的生成框。',
        extra: h(Badge, { color: TEAL, bg: tint(C.accent,10) }, String(recipes.length) + ' 个'),
      },
        h('div', { style: S.row },
          h('input', { style: Object.assign({}, S.input, { flex: '1 1 260px' }), value: q, onChange: function (e) { setQ(e.target.value) }, placeholder: '搜玩法：海报、手办、猫咪、镜头推近…' }),
          h('select', { style: S.select, value: cat, onChange: function (e) { setCat(e.target.value) } },
            h('option', { value: 'all' }, '全部类别'),
            cats.map(function (c) { return h('option', { key: c.id, value: c.id }, c.name) })
          )
        ),
        selected ? h('div', { style: { border: '1px solid #d8e8f5', borderRadius: 12, padding: 12, background: '#fbfdff', marginTop: 10 } },
          h('div', { style: { display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'center' } },
            h('div', null,
              h('div', { style: { fontSize: 13, fontWeight: 700 } }, selected.title),
              h('div', { style: S.hint }, selected.description)
            ),
            h('button', { type: 'button', style: S.btnGhost, onClick: function () { setSelected(null) } }, '收起')
          ),
          h('div', { style: S.row, marginTop: 10 },
            (selected.slots || []).map(function (s) {
              return h(Field, { key: s.key, label: s.label, style: { flex: '1 1 180px' } },
                h('input', { style: S.input, value: slots[s.key] || '', onChange: function (e) { setSlots(Object.assign({}, slots, { [s.key]: e.target.value })); } }),
                s.hint ? h('span', { style: S.hint }, s.hint) : null
              )
            })
          ),
          h(Field, { label: '补充要求（可选）' }, h('input', { style: S.input, value: extra, onChange: function (e) { setExtra(e.target.value) }, placeholder: '例如：改成竖版、加一点暖色' })),
          h('div', { style: S.row, marginTop: 8 },
            h('button', { type: 'button', style: S.btnMain, onClick: apply }, '套用这个玩法'),
            h('span', { style: S.hint }, '套用后可以在上面的提示词框继续改；生成记录会标上玩法名。')
          )
        ) : null,
        h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill,minmax(158px,1fr))', gap: 8, marginTop: 10, maxHeight: 430, overflow: 'auto', paddingRight: 4 } },
          filtered.map(function (r) {
            var accent = RECIPE_ACCENT[r.category] || BRAND
            return h('button', {
              key: r.id, type: 'button', onClick: function () { choose(r) },
              style: { textAlign: 'left', border: '1px solid ' + LINE_SOFT, borderRadius: 10, background: 'linear-gradient(145deg,#fff,' + accent + '12)', padding: 9, cursor: 'pointer', minHeight: 82 },
            },
              h('div', { style: { display: 'flex', gap: 5, alignItems: 'center', flexWrap: 'wrap' } },
                h(Badge, { color: accent, bg: accent + '14' }, r.categoryName || RECIPE_NAME[r.category] || r.category),
                h(Badge, { color: MUTED }, r.kind === 'video' ? '视频' : '图片')
              ),
              h('div', { style: { fontSize: 12, fontWeight: 700, margin: '6px 0 3px', color: SUB } }, r.title),
              h('div', { style: { fontSize: 10.5, color: MUTED, lineHeight: 1.45, display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' } }, r.description)
            )
          })
        ),
        filtered.length ? null : h('div', { style: S.hint }, '没有匹配的玩法。')
      )
    }

    function MediaPage(props) {
      var snap = props.snap
      var run = props.run
      var go = props.go
      var media = snap.media || {}
      var families = media.families || []
      var jobs = media.jobs || []
      var [source, setSource] = React.useState(snap.config.source || 'auto')
      var [modelsDir, setModelsDir] = React.useState(media.modelsDir || '')
      var [openVendors, setOpenVendors] = React.useState({})
      var [openFamily, setOpenFamily] = React.useState('')
      var [demo, setDemo] = React.useState(false)
      var [demoPct, setDemoPct] = React.useState(0)
      var [busy, setBusy] = React.useState(false)
      var engine = media.engine || {}
      var em = engine.models || {}
      var runtime = engine.runtime || {}
      var outputs = engine.outputs || []
      var api = engine.api || media.api || {}
      var tela = engine.tela || {}
      var recipes = engine.recipes || []
      var apiReady = Boolean(api.enabled && api.configured)
      var [mode, setMode] = React.useState('image')
      var apiModeReady = Boolean(apiReady && (mode === 'video' ? api.videoModel : api.imageModel))
      var [backend, setBackend] = React.useState('local')
      var [prompt, setPrompt] = React.useState('一只戴围巾的柴犬，坐在窗边看雪，电影感光线')
      var [genW, setGenW] = React.useState('512')
      var [genH, setGenH] = React.useState('512')
      var [genSteps, setGenSteps] = React.useState('4')
      var [genSeconds, setGenSeconds] = React.useState(String(api.videoSeconds || 5))
      var [recipeId, setRecipeId] = React.useState('')
      var [recipeTitle, setRecipeTitle] = React.useState('')
      var [recipeSlots, setRecipeSlots] = React.useState({})
      var [extraPrompt, setExtraPrompt] = React.useState('')
      var [genBusy, setGenBusy] = React.useState(false)
      var [genPct, setGenPct] = React.useState(0)
      var [gen, setGen] = React.useState(null)
      var [genErr, setGenErr] = React.useState('')
      var [genStart, setGenStart] = React.useState(0)
      var [nowTick, setNowTick] = React.useState(Date.now())
      React.useEffect(function () {
        if (!apiReady && backend === 'api') setBackend('local')
      }, [apiReady, backend])
      React.useEffect(function () {
        if (!genBusy) return
        var t = setInterval(function () {
          setNowTick(Date.now())
          var cur = (snap.media && snap.media.engine && snap.media.engine.current) || null
          if (cur && cur.status === 'running') setGenPct(Number(cur.percent) || 2)
        }, 1000)
        return function () { clearInterval(t) }
      }, [genBusy, snap.media])
      function setSize(w, h) { setGenW(String(w)); setGenH(String(h)) }
      function switchBackend(v) {
        setBackend(v)
        if (v === 'api') {
          var rawSize = mode === 'video' ? api.videoSize : api.imageSize
          var sz = String(rawSize || (mode === 'video' ? '1280x720' : '1024x1024')).split('x')
          setSize(sz[0] || 1024, sz[1] || 1024)
        } else if (v === 'tela') {
          setMode('video')
          setSize(640, 384)
          setGenSteps('8')
          setGenSeconds('5')
        } else {
          setSize(512, 512)
        }
      }
      function switchMode(m) {
        setMode(m)
        var cloud = backend === 'api' && Boolean(m === 'video' ? api.videoModel : api.imageModel)
        if (backend === 'api' && !cloud) setBackend('local')
        if (cloud) {
          var vs = String((m === 'video' ? api.videoSize : api.imageSize) || (m === 'video' ? '1280x720' : '1024x1024')).split('x')
          setSize(vs[0] || 1024, vs[1] || 1024)
        } else if (backend === 'tela') {
          setSize(640, m === 'video' ? 384 : 512)
        } else {
          setSize(512, m === 'video' ? 384 : 512)
        }
      }
      function generate() {
        if (!prompt.trim() || genBusy) return
        if (backend === 'api' && !apiReady) { setGenErr('云端 API 还没启用：先填地址、模型和密钥，并点保存。'); return }
        if (backend === 'api' && !apiModeReady) { setGenErr(mode === 'video' ? '云端视频模型还没填。' : '云端图片模型还没填。'); return }
        setGenErr('')
        setGenBusy(true)
        setGen(null)
        setGenPct(2)
        setGenStart(Date.now())
        setNowTick(Date.now())
        var payload = {
          action: 'mediaGenerate', mode: mode, prompt: prompt,
          backend: backend,
          width: Number(genW), height: Number(genH), size: genW + 'x' + genH,
          steps: Number(genSteps), seconds: Number(genSeconds),
        }
        if (mode === 'video') {
          payload.frames = Math.max(8, Math.min(240, Number(genSeconds) * 8))
          payload.fps = 8
        }
        if (recipeId) {
          payload.recipeId = recipeId
          payload.recipeSlots = recipeSlots
          payload.extraPrompt = extraPrompt
        }
        run(payload).then(function (r) {
          setGen(r)
          setGenPct(100)
        }).catch(function (e) {
          setGenErr(e && e.message ? e.message : String(e))
        }).finally(function () { setGenBusy(false) })
      }
      var sizeOptions = mode === 'video'
        ? (backend === 'api'
          ? [['1280x720', '1280 × 720 横屏'], ['720x1280', '720 × 1280 竖屏'], ['1024x1024', '1024 × 1024 方形'], ['1920x1080', '1920 × 1080 全高清']]
          : backend === 'tela'
            ? [['640x384', '640 × 384 省显存'], ['512x512', '512 × 512 方形'], ['768x448', '768 × 448 宽屏']]
            : [['512x512', '512 × 512 方形'], ['512x384', '512 × 384 横向']])
        : (backend === 'api'
          ? [['1024x1024', '1024 × 1024 方形'], ['1536x1024', '1536 × 1024 横向'], ['1024x1536', '1024 × 1536 竖版'], ['2048x2048', '2048 × 2048']]
          : backend === 'tela'
            ? [['512x512', '512 × 512 方形'], ['640x384', '640 × 384 横向']]
            : [['512x512', '512 × 512 方形'], ['512x384', '512 × 384 横向'], ['384x384', '384 × 384 小图'], ['512x768', '512 × 768 竖版']])
      var jobMap = {}
      jobs.forEach(function (j) { jobMap[j.familyId] = j })
      React.useEffect(function () {
        if (!demo) return
        setDemoPct(3)
        var timer = setInterval(function () {
          setDemoPct(function (v) { return v >= 94 ? 94 : Math.min(94, v + 2 + Math.floor(Math.random() * 4)) })
        }, 650)
        return function () { clearInterval(timer) }
      }, [demo])
      function saveMediaDir() {
        setBusy(true)
        run({ action: 'patch', patch: { media: { modelsDir: modelsDir.trim() } } }, '媒体模型目录已保存').catch(function () {}).finally(function () { setBusy(false) })
      }
      var groups = []
      var groupIndex = {}
      families.forEach(function (f) {
        var key = f.vendor + '/' + f.kind
        if (!groupIndex[key]) { groupIndex[key] = { key: key, vendor: f.vendor, kind: f.kind, items: [] }; groups.push(groupIndex[key]) }
        groupIndex[key].items.push(f)
      })
      var running = null
      for (var ji = 0; ji < jobs.length; ji++) {
        if (jobs[ji].status === 'running' || jobs[ji].status === 'resolving') { running = jobs[ji]; break }
      }
      function fmtVram(f) { return '显存 ' + (f.minVramGB || '?') + 'GB 起 · 推荐 ' + (f.recommendedVramGB || '?') + 'GB' }
      return h('div', null,
        h(SubHeader, { title: '媒体创作', sub: '本机模型或云端 API；图片、视频和 40 个玩法都在这里。', onBack: function () { go('root') } }),
        h('div', { style: { display: 'flex', flexDirection: 'column', gap: 12 } },
          h(Card, {
            title: '生成图片 / 视频',
            sub: '描述你想要的画面。用本机模型不联网；用云端 API 更快、更省显存。',
            extra: h(Badge, { color: apiReady ? GOOD : MUTED, bg: apiReady ? tint(C.success,10) : tint(C.textMuted,10) }, apiReady ? '云端可用' : '仅本机'),
          },
            h('div', { style: S.row },
              h('button', { type: 'button', style: mode === 'image' ? S.btnMain : S.btn, onClick: function () { switchMode('image') } }, h(Icon, { name: 'image', size: 13 }), ' 图片'),
              h('button', { type: 'button', style: mode === 'video' ? S.btnMain : S.btn, onClick: function () { switchMode('video') } }, h(Icon, { name: 'video', size: 13 }), ' 视频'),
              h('span', { style: S.hint }, mode === 'video' ? '视频会生成 MP4；云端模型按秒计费' : '图片会存进最近生成，可下载复用')
            ),
            h('div', { style: S.row },
              h('button', { type: 'button', style: backend === 'local' ? S.btnMain : S.btn, onClick: function () { switchBackend('local') } }, '本机模型'),
              h('button', { type: 'button', style: backend === 'api' ? S.btnMain : S.btn, disabled: !apiReady, onClick: function () { switchBackend('api') } }, '云端 API'),
              h('button', { type: 'button', style: backend === 'tela' ? S.btnMain : S.btn, onClick: function () { switchBackend('tela') } }, 'Tela 视频'),
              h('span', { style: S.hint }, backend === 'tela' ? (tela.running ? (tela.gpuSupported ? 'Tela / MiniMax-H3 已就绪' : 'Tela 服务在跑，但这张显卡不满足 sm_80+') : (tela.installed ? 'Tela 已安装，首次生成会自动启动服务' : '未找到 Tela；在下方填写运行时目录')) : apiReady ? (backend === 'api' ? (apiModeReady ? '使用 ' + (mode === 'video' ? (api.videoModel || '云端视频模型') : (api.imageModel || '云端图片模型')) : '这个模式还没填云端模型') : '本机推理会先释放文本模型') : '要使用云端，先在下面填地址、模型和密钥')
            ),
            h('textarea', {
              style: Object.assign({}, S.input, { minHeight: 72, padding: 9, resize: 'vertical', width: '100%', boxSizing: 'border-box' }),
              value: prompt,
              placeholder: '描述你想要的画面，例如“一只橘猫趴在窗台上，午后阳光，写实风格”；中英混合也可以。',
              onChange: function (e) { setPrompt(e.target.value); if (recipeId) { setRecipeId(''); setRecipeTitle(''); setRecipeSlots({}); setExtraPrompt('') } },
            }),
            recipeTitle ? h('div', { style: S.hint }, '已套用玩法：' + recipeTitle + '。如果在提示词框里改了字，玩法标记会自动取消。') : null,
            h('div', { style: S.hint }, '需要参考图时，在聊天里附上图片并选中媒体模型；云端参考图会自动走编辑接口。'),
            h('div', { style: S.row },
              h(Field, { label: '画面尺寸' },
                h('select', { style: S.select, value: genW + 'x' + genH, onChange: function (e) { var p = e.target.value.split('x'); setSize(p[0], p[1]) } },
                  sizeOptions.map(function (o) { return h('option', { key: o[0], value: o[0] }, o[1]) })
                )
              ),
              mode === 'video'
                ? h(Field, { label: '视频秒数' },
                  h('input', { style: Object.assign({}, S.input, { width: 72 }), type: 'number', min: 1, max: 30, value: genSeconds, onChange: function (e) { setGenSeconds(e.target.value) } }),
                  h('span', { style: S.hint }, backend === 'api' ? '按供应商限制，1–30 秒' : '本机按帧数合成')
                )
                : (backend === 'local' ? h(Field, { label: '精细度' },
                  h('input', { style: Object.assign({}, S.input, { width: 72 }), type: 'number', min: 1, max: 30, value: genSteps, onChange: function (e) { setGenSteps(e.target.value) } }),
                  h('span', { style: S.hint }, '4 步已经够用；越大越慢')
                ) : h('span', { style: S.hint }, '云端模型不需要步数；尺寸和模型由供应商决定。'))
            ),
            h('div', { style: S.row },
              h('button', { type: 'button', style: S.btnMain, disabled: genBusy || !prompt.trim() || (backend === 'api' && !apiModeReady) || (backend === 'tela' && !tela.installed), onClick: generate }, genBusy ? '正在生成…' : (mode === 'image' ? '生成图片' : '生成视频')),
              h('span', { style: S.hint }, backend === 'api' ? '云端 API 生成；不占本机显存。' : backend === 'tela' ? (tela.gpuSupported ? 'Tela / MiniMax-H3 本地生成；需要 sm_80+ 显卡和足够显存。' : (tela.blocked || 'Tela 未就绪，先在下面启动并检查显卡。')) : (runtime.error || ('本机引擎 ' + (runtime.version || '') + (engine.ffmpeg ? ' · 可合成视频' : ' · 视频合成还需 ffmpeg'))))
            ),
            h('div', { style: S.row },
              h('span', { style: S.hint }, backend === 'api'
                ? '当前模型：' + (mode === 'video' ? (api.videoModel || '未填') : (api.imageModel || '未填')) + (api.baseURL ? ' · ' + api.baseURL : '')
                : backend === 'tela'
                  ? '当前模型：Tela / MiniMax-H3 · ' + (tela.engineVersion || '未运行') + (tela.gpu ? ' · ' + (tela.gpu.name || '') + ' ' + (tela.gpu.arch || '') : '')
                  : '生图：' + (em.image ? (em.image.installed ? 'SD-Turbo 已安装' : '还没下载（' + em.image.totalGB + 'GB）') : '—') + ' · 视频：本机 Wan/H3 在模型下拉里选'),
              backend === 'local' && (!em.image || !em.image.installed) ? h('button', { type: 'button', style: S.btn, disabled: busy, onClick: function () { setBusy(true); run({ action: 'mediaDownload', familyId: 'sd-turbo-5.2g', source: source }, '已开始下载生图模型').catch(function () {}).finally(function () { setBusy(false) }) } }, '下载生图模型（4.9GB）') : null
            ),
            genBusy ? h(MediaWaitingCard, {
              percent: genPct,
              mode: mode,
              model: backend === 'api'
                ? (mode === 'video' ? (api.videoModel || '云端视频模型') : (api.imageModel || '云端图片模型'))
                : backend === 'tela'
                  ? 'Tela / MiniMax-H3'
                  : (mode === 'video' ? 'SD-Turbo 静帧 + 本地合成' : 'SD-Turbo'),
              label: '正在' + (backend === 'api' ? '通过云端 ' : backend === 'tela' ? '通过 Tela ' : '在本机') + '生成' + (mode === 'video' ? '视频' : '图片') + ' · 已用 ' + Math.round((nowTick - genStart) / 1000) + ' 秒',
              hint: backend === 'api' ? '云端任务在供应商侧排队；不要关闭 Harness。' : backend === 'tela' ? 'Tela 任务在本地 GPU 上执行；首次启动服务和加载模型会久一点，不要关闭 Harness。' : (mode === 'video' ? '先生成一张静帧，再在本机合成运镜；大约 3–5 分钟。生成时请不要关闭 Harness。' : 'CPU 生成会慢一些；512×512 大约 2–3 分钟。生成时请不要关闭 Harness。')
            }) : null,
            gen && gen.ok ? h('div', { style: { border: '1px solid #d8e8f5', borderRadius: 12, padding: 10, background: '#fbfdff' } },
              h('div', { style: { fontSize: 12, fontWeight: 650, marginBottom: 8 } }, (gen.mode === 'video' ? '视频' : '图片') + ' 已生成 · ' + (Math.round((gen.elapsedMs || 0) / 10) / 100) + ' 秒 · ' + (gen.backend === 'api' ? '云端' : gen.backend === 'tela' ? 'Tela' : '本机') + ' · 种子 ' + (gen.seed == null ? '—' : gen.seed)),
              gen.mode === 'video'
                ? h('video', { controls: true, src: gen.url, style: { width: '100%', maxHeight: 420, borderRadius: 10, background: '#000' } })
                : h('img', { src: gen.url, style: { width: '100%', maxWidth: 512, borderRadius: 10, display: 'block' } }),
              h('div', { style: S.row },
                h('a', { href: gen.url, download: gen.name, style: Object.assign({}, S.btn, { textDecoration: 'none' }) }, '下载文件'),
                h('button', { type: 'button', style: S.btn, onClick: function () { setGen(null) } }, '收起')
              )
            ) : null,
            genErr ? h('div', { style: { color: BAD, fontSize: 11.5, lineHeight: 1.6 } }, genErr) : null,
            outputs.length ? h('div', null,
              h('div', { style: { fontSize: 12, fontWeight: 650, margin: '10px 0 6px' } }, '最近生成'),
              h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill,minmax(112px,1fr))', gap: 8 } },
                outputs.map(function (o) {
                  return h('a', { key: o.name, href: o.url, target: '_blank', rel: 'noreferrer', style: { display: 'block', border: '1px solid #e2edf6', borderRadius: 9, overflow: 'hidden', background: '#fff', textDecoration: 'none', color: SUB } },
                    o.kind === 'video'
                      ? h('div', { style: { height: 82, background: '#101828', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#9fd4ff' } }, h(Icon, { name: 'video', size: 22 }))
                      : h('img', { src: o.url, style: { width: '100%', height: 82, objectFit: 'cover', display: 'block' } }),
                    h('div', { style: { padding: '5px 7px', fontSize: 10, color: MUTED, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } }, (o.backend === 'api' ? '云 · ' : '') + (o.recipeTitle ? o.recipeTitle : o.name))
                  )
                })
              )
            ) : null
          ),
          h(MediaApiCard, { snap: snap, run: run }),
          h(MediaTelaCard, { snap: snap, run: run }),
          h(MediaRecipesCard, {
            recipes: recipes,
            onApply: function (recipe, renderedPrompt, slots, extra) {
              setMode(recipe.kind === 'video' ? 'video' : 'image')
              setPrompt(renderedPrompt)
              setRecipeId(recipe.id)
              setRecipeTitle(recipe.title)
              setRecipeSlots(slots || {})
              setExtraPrompt(extra || '')
              if (recipe.size) {
                var p = String(recipe.size).split('x')
                if (backend === 'api') setSize(p[0], p[1])
                else setSize(512, recipe.kind === 'video' ? 384 : 512)
              }
              if (recipe.kind === 'video' && recipe.seconds) setGenSeconds(String(recipe.seconds))
              if (backend === 'api') {
                if (recipe.kind === 'video' && api.videoSize) { var vp = String(api.videoSize).split('x'); setSize(vp[0], vp[1]) }
                if (recipe.kind !== 'video' && api.imageSize) { var ip = String(api.imageSize).split('x'); setSize(ip[0], ip[1]) }
              }
            },
          }),
          h(Card, { title: '创作模型文件夹', sub: '每个模型单独一个子文件夹。', extra: h(Badge, { color: TEAL, bg: tint(C.accent,10) }, '由插件管理') },
            h('div', { style: S.metricRow },
              h('div', { style: S.metric }, h('div', { style: S.metricVal }, media.installed || 0), h('div', { style: S.metricLab }, '已下载模型 / 共 ' + (media.totalFamilies || families.length))),
              h('div', { style: S.metric }, h('div', { style: S.metricVal }, fmtSize(media.downloadedGB || 0)), h('div', { style: S.metricLab }, '已占用空间')),
              h('div', { style: S.metric }, h('div', { style: S.metricVal }, snap.hardware ? snap.hardware.vramGB + 'GB' : '—'), h('div', { style: S.metricLab }, '这台电脑的显存'))
            ),
            h('div', { style: S.code }, '模型文件夹：' + (media.modelsDir || '')),
            h('div', { style: S.row },
              h('input', { style: S.input, value: modelsDir, onChange: function (e) { setModelsDir(e.target.value) }, placeholder: '留空使用默认文件夹' }),
              h('button', { type: 'button', style: S.btn, onClick: function () { run({ action: 'pickDirectory' }).then(function (r) { if (r && r.path) setModelsDir(r.path) }).catch(function () {}) } }, '选择…'),
              h('button', { type: 'button', style: S.btnMain, disabled: busy, onClick: saveMediaDir }, busy ? '保存中…' : '保存'),
              h('button', { type: 'button', style: S.btn, onClick: function () { run({ action: 'mediaOpenFolder' }, '已打开模型文件夹').catch(function () {}) } }, '打开文件夹')
            ),
            h('div', { style: S.hint }, '这台电脑有 ' + (snap.hardware ? snap.hardware.vramGB : '?') + 'GB 显存：Wan 14B / H3 这类大视频模型更适合下载收藏，真正生成建议 8GB 以上显存。')
          ),
          h(Card, { title: '生成时的等待动画', sub: '生成图片或视频时，这张卡片会显示进度和已用时间。', extra: h('button', { type: 'button', style: S.btnGhost, onClick: function () { setDemo(!demo); setDemoPct(0) } }, demo ? '停止预览' : '预览动画') },
            h(MediaWaitingCard, {
              percent: running ? running.percent : demoPct,
              model: running ? running.name : 'Qwen-Image 2.1',
              mode: 'image',
              label: running ? '正在下载 / 准备媒体模型' : (demo ? '正在生成图片' : '预览：点击右上角开始'),
              hint: running ? (fmtBytes(running.doneBytes) + ' / ' + fmtBytes(running.totalBytes) + ' · ' + fmtSpeed(running.bytesPerSec)) : '上面点“生成图片”或“生成视频”时，会显示同样的等待卡片。'
            })
          ),
          h(Card, { title: '下载设置', sub: '图片和视频模型比较大，建议放在空间充足的硬盘。' },
            h('div', { style: S.row },
              h(Field, { label: '从哪里下载', style: { flex: '1 1 220px' } },
                h('select', { style: S.select, value: source, onChange: function (e) { setSource(e.target.value) } },
                  (snap.mediaSources || snap.sources || []).map(function (s) { return h('option', { key: s.id, value: s.id }, s.label) })
                )
              ),
              h('span', { style: S.hint }, '当前：' + sourceLabel(source) + ' · 下载失败会自动换源')
            )
          ),
          h('div', { style: { display: 'flex', flexDirection: 'column', gap: 14 } },
            groups.map(function (g) {
              var open = Boolean(openVendors[g.key])
              function toggle() {
                setOpenVendors(function (old) { return Object.assign({}, old, { [g.key]: !old[g.key] }) })
              }
              return h('div', { key: g.key, style: { display: 'flex', flexDirection: 'column', gap: 9 } },
                h('div', { style: Object.assign({}, S.vendorHead, { cursor: 'pointer' }), role: 'button', tabIndex: 0, onClick: toggle, onKeyDown: function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle() } }, 'aria-expanded': open ? 'true' : 'false' },
                  vendorAvatar(g.vendor),
                  h('div', { style: { flex: '1 1 auto', minWidth: 0 } },
                    h('div', { style: { fontSize: 12.5, fontWeight: 700 } }, vendorInfo(g.vendor).name + ' · ' + (g.kind === 'video' ? '视频模型' : '生图模型')),
                    h('div', { style: S.hint }, g.items.length + ' 个模型 · 点击展开')
                  ),
                  h('span', { style: S.vendorCount }, g.items.length + ' 个'),
                  h('span', { style: Object.assign({}, S.arrow, { transform: open ? 'rotate(90deg)' : 'rotate(0deg)', transition: 'transform .15s ease' }) }, '›')
                ),
                open ? g.items.map(function (f) {
                  var job = jobMap[f.id]
                  var isOpen = openFamily === f.id
                  return h('div', { key: f.id, style: S.accordion },
                    h('div', { style: S.familyHead, onClick: function () { setOpenFamily(isOpen ? '' : f.id) } },
                      h('div', { style: { flex: '1 1 auto', minWidth: 0 } },
                        h('div', { style: { fontSize: 13, fontWeight: 650, display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' } },
                          f.name,
                          h(MediaKindBadge, { f: f }),
                          f.distilled ? h(Badge, { color: WARN, bg: tint(C.warning,10) }, '蒸馏 / 压缩版') : null,
                          f.installed ? h(Badge, { color: GOOD, bg: tint(C.success,10) }, '已下载') : null
                        ),
                        h('div', { style: S.hint }, f.params + ' · ' + f.mode + ' · ' + fmtSize(f.totalGB) + ' · ' + fmtVram(f) + (job ? ' · ' + job.status + ' ' + pctText(job.percent) : ''))
                      ),
                      h('span', { style: Object.assign({}, S.arrow, { transform: isOpen ? 'rotate(90deg)' : 'rotate(0deg)', transition: 'transform .15s ease' }) }, '›')
                    ),
                    isOpen ? h('div', { style: { padding: '0 12px 10px' } },
                      h('div', { style: S.hint }, f.note || ''),
                      h('div', { style: S.hint }, '保存位置：' + (f.dir || (media.modelsDir || '') + '\\' + f.id)),
                      h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap', margin: '8px 0' } },
                        (f.tags || []).map(function (t) { return h(Badge, { key: t }, t) }),
                        h(Badge, null, f.license || '见仓库')
                      ),
                      f.components.map(function (c) {
                        return h('div', { key: c.repo + c.path, style: { display: 'flex', gap: 8, alignItems: 'center', padding: '5px 0', borderBottom: '1px solid ' + LINE_SOFT, flexWrap: 'wrap' } },
                          h('span', { style: { fontSize: 11.5, fontWeight: 600 } }, c.path.split('/').pop()),
                          h('span', { style: S.hint }, fmtSize(c.gb) + (c.label ? ' · ' + c.label : '')),
                          c.optional ? h(Badge, { color: MUTED }, '可选') : null
                        )
                      }),
                      h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 8 } },
                        f.installed
                          ? h('span', { style: { display: 'inline-flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' } },
                            h(Badge, { color: GOOD, bg: tint(C.success,10) }, '已保存到本地媒体目录'),
                            h('button', { type: 'button', style: S.btn, onClick: function () { run({ action: 'mediaOpenFolder' }, '已打开媒体目录').catch(function () {}) } }, '目录')
                          )
                          : job && (job.status === 'running' || job.status === 'resolving')
                            ? h('span', { style: { display: 'inline-flex', gap: 8, alignItems: 'center', flex: '1 1 320px' } },
                              h('span', { style: S.hint }, pctText(job.percent) + ' · ' + fmtBytes(job.doneBytes) + ' / ' + fmtBytes(job.totalBytes) + ' · ' + fmtSpeed(job.bytesPerSec)),
                              h('button', { type: 'button', style: S.btnDanger, onClick: function () { run({ action: 'mediaCancel', familyId: f.id }, '已取消媒体下载').catch(function () {}) } }, '取消')
                            )
                            : h('button', { type: 'button', style: S.btnMain, disabled: busy, onClick: function () { setBusy(true); run({ action: 'mediaDownload', familyId: f.id, source: source }, '已加入媒体下载队列').catch(function () {}).finally(function () { setBusy(false) }) } }, h(Icon, { name: 'download', size: 12 }), ' 下载模型'),
                        job ? h('button', { type: 'button', style: S.btnGhost, onClick: function () {
                          if (job.status === 'running' || job.status === 'resolving') return
                          run({ action: 'mediaRemoveRecord', familyId: f.id }, '已删除媒体下载记录').catch(function () {})
                        } }, '删除记录') : null,
                        f.missing && f.missing.length && !f.installed ? h('span', { style: S.hint }, '缺 ' + f.missing.length + ' 个文件') : null
                      )
                    ) : null
                  )
                }) : null
              )
            })
          ),
          h(Card, { title: '媒体下载记录', sub: '只清记录，不删权重。', extra: jobs.length ? h('button', { type: 'button', style: S.btnGhost, onClick: function () { run({ action: 'mediaClearRecords' }, '已清空媒体记录').catch(function () {}) } }, '清空记录') : null },
            jobs.length ? jobs.slice().reverse().map(function (j) {
              return h('div', { key: j.id || j.key, style: { padding: '6px 0', borderBottom: '1px solid ' + LINE_SOFT } },
                h('div', { style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' } },
                  h('span', { style: { fontSize: 12, fontWeight: 620 } }, j.name),
                  h(Badge, { color: j.status === 'done' ? GOOD : j.status === 'error' ? BAD : j.status === 'running' ? BRAND : WARN }, j.status === 'done' ? '已完成' : j.status === 'error' ? '失败' : j.status === 'running' ? '下载中' : '已中断'),
                  h('span', { style: S.hint }, pctText(j.percent) + ' · ' + fmtBytes(j.doneBytes) + ' / ' + fmtBytes(j.totalBytes)),
                  j.status === 'running' ? null : h('button', { type: 'button', style: S.btnGhost, onClick: function () {
                    run({ action: 'mediaRemoveRecord', familyId: j.familyId }, '已删除媒体记录').catch(function () {})
                  } }, '删除记录')
                ),
                j.status === 'running' ? h(Bar, { percent: j.percent }) : null,
                j.error ? h('div', { style: { color: BAD, fontSize: 11.5 } }, j.error) : null
              )
            }) : h('div', { style: S.hint }, '还没有媒体下载任务。')
          )
        )
      )
    }

    function ServerPage(props) {
      var snap = props.snap
      var run = props.run
      var go = props.go
      var st = snap.runtime.server || {}
      var tk = snap.tokens || {}
      var models = snap.models || []
      var [modelId, setModelId] = React.useState(st.modelId || (models[0] && models[0].modelId) || '')
      var [logs, setLogs] = React.useState(st.logTail || [])
      React.useEffect(function () { setLogs(st.logTail || []) }, [st.logTail && st.logTail.length])
      var running = st.status === 'running'
      function refreshLogs() {
        run({ action: 'serverLogs' }).then(function (r) { setLogs(r.logs || []) }).catch(function () {})
      }
      return h('div', null,
        h(SubHeader, { title: '本地 AI 服务', sub: '手动启动、停止；切换模型由插件自动处理。', onBack: function () { go('root') } }),
        h('div', { style: { display: 'flex', flexDirection: 'column', gap: 12 } },
          h(Card, { title: st.engine === 'diskinfer' ? '本地模型服务（硬盘直读）' : st.engine === 'stratum' ? '本地模型服务（Stratum 分层）' : '本地模型服务', extra: h(Badge, { color: running ? GOOD : st.status === 'starting' || st.status === 'loading' ? WARN : BAD, bg: running ? tint(C.success,10) : 'transparent' }, running ? '正在运行' : st.status === 'starting' || st.status === 'loading' ? '正在启动' : '已停止') },
            h('div', { style: S.metricRow },
              h('div', { style: S.metric }, h('div', { style: S.metricVal }, running ? (st.modelName || '—') : '—'), h('div', { style: S.metricLab }, '当前模型')),
              h('div', { style: S.metric }, h('div', { style: S.metricVal }, st.port || '—'), h('div', { style: S.metricLab }, '端口号')),
              h('div', { style: S.metric }, h('div', { style: S.metricVal }, st.ctx || '—'), h('div', { style: S.metricLab }, '最多记住')),
              st.diskStream
                ? h('div', { style: S.metric }, h('div', { style: S.metricVal }, (st.arenaMiB || 0) + ' MB'), h('div', { style: S.metricLab }, '临时内存 · 专家快读 ' + (st.diskMoe ? '开' : '关')))
                : h('div', { style: S.metric }, h('div', { style: S.metricVal }, st.ngl == null ? '—' : st.ngl), h('div', { style: S.metricLab }, '显卡层数 / 线程 ' + (st.threads || '—')))
            ),
            running ? h('div', { style: S.code }, st.apiBase + ' · 密钥由插件自动管理') : null,
            running ? h('div', { style: S.hint },
              '实际可记住：' + (st.ctx || '—') + ' token（' +
              (st.ctxSource === 'probe' ? '启动后实测' : (st.engine === 'diskinfer' ? '按启动设置，硬盘直读无实测接口' : st.engine === 'stratum' ? '按启动设置，Stratum 无 /props' : '按启动设置')) + '）' +
              (st.nativeContextLength && Number(st.nativeContextLength) !== Number(st.ctx) ? ' · 模型文件标称 ' + st.nativeContextLength : '') +
              (st.ctxAdjusted ? ' · 已按运行时校正' : '')) : null,
            h('div', { style: S.hint },
              '字数统计：' + (tk.mode === 'exact'
                ? '精确计数（最近误差 ' + (tk.lastDeltaPct > 0 ? '+' : '') + (tk.lastDeltaPct || 0) + '%）'
                : '默认估算（约 1.7 字算 1 个 token；带工具或超过 8000 字时自动精确）') +
              ' · 精确 ' + (tk.exactCount || 0) + ' / 估算 ' + (tk.estimateCount || 0) +
              (tk.fallbackCount ? ' / 回退 ' + tk.fallbackCount : '') +
              (tk.cacheHits ? ' · 缓存命中 ' + tk.cacheHits : '')
            ),
            h('div', { style: S.row },
              h('select', { style: Object.assign({}, S.select, { flex: '1 1 240px' }), value: modelId, onChange: function (e) { setModelId(e.target.value) } },
                models.length ? models.map(function (m) { return h('option', { key: m.modelId, value: m.modelId }, m.familyName + ' · ' + m.label) }) : h('option', { value: '' }, '（还没有模型）')
              ),
              h('button', { type: 'button', style: S.btnMain, disabled: !modelId || running, onClick: function () { run({ action: 'start', modelId: modelId }, '正在启动服务').catch(function () {}) } }, h(Icon, { name: 'play', size: 12 }), ' 启动'),
              h('button', { type: 'button', style: S.btn, disabled: !running, onClick: function () { run({ action: 'stop' }, '已停止服务').catch(function () {}) } }, h(Icon, { name: 'stop', size: 12 }), ' 停止'),
              h('button', { type: 'button', style: S.btn, onClick: function () { run({ action: 'restart', modelId: modelId || st.modelId }, '正在重启').catch(function () {}) } }, h(Icon, { name: 'refresh', size: 12 }), ' 重启')
            ),
            st.error ? h('div', { style: { color: BAD, fontSize: 11.5, whiteSpace: 'pre-wrap' } }, st.error) : null
          ),
          h(Card, { title: '对话还能记多少', sub: '按最近一次请求计算：剩余 = 模型上限 − 已经用掉 − 给回答预留。' },
            (function () {
              var b = snap.budget || {}
              if (!b.total) {
                return h('div', { style: S.hint }, '启动模型并聊一句后，这里会显示已用、剩余和给回答预留的空间；上限来自运行时实测，不用模型标称值代替。')
              }
              var tone = (b.level === 'bad' || b.level === 'over') ? BAD : b.level === 'watch' ? WARN : b.level === 'ok' ? GOOD : MUTED
              var usedW = Math.max(0, Math.min(100, Number(b.usedPct) || 0))
              var resW = Math.max(0, Math.min(100 - usedW, Number(b.reservedPct) || 0))
              var sysW = b.total ? Math.max(0, (Number(b.system) || 0) / b.total * 100) : 0
              var hisW = b.total ? Math.max(0, (Number(b.history) || 0) / b.total * 100) : 0
              var toolW = b.total ? Math.max(0, (Number(b.tools) || 0) / b.total * 100) : 0
              var sectionW = sysW + hisW + toolW
              var hasSections = sectionW > 0
              var hint = b.requested
                ? '已用 ' + (Number(b.usedPct) || 0) + '% · ' + (b.tokenSource === 'exact' ? '精确计数' : '按字数估算') +
                  (b.overflow ? ' · 已经超过上限，输入会被压缩或拒答' : '') +
                  (b.squeezed ? ' · 输入加回答超过上限，已自动收紧回答长度' : '') +
                  (b.at ? ' · ' + String(b.at).slice(11, 16) : '')
                : '还没有请求：先显示模型上限，聊一句后会填入已用和预留。'
              if (b.bridge && b.bridge.tools) {
                hint += ' · 工具 ' + b.bridge.tools + '/' + (b.bridge.total || b.bridge.tools) + ' 个' +
                  (b.bridge.dropped ? '（尾部 ' + b.bridge.dropped + ' 个未列出，指令保留）' : '')
              }
              var barKids = hasSections
                ? [
                    h('div', { key: 'sys', title: '系统提示 ' + fmtTokens(b.system), style: { width: sysW + '%', height: '100%', background: BRAND } }),
                    h('div', { key: 'his', title: '历史对话 ' + fmtTokens(b.history), style: { width: hisW + '%', height: '100%', background: TEAL } }),
                    h('div', { key: 'tool', title: '工具结果 ' + fmtTokens(b.tools), style: { width: toolW + '%', height: '100%', background: WARN } }),
                    h('div', { key: 'res', title: '回答预留 ' + fmtTokens(b.reserved), style: { width: resW + '%', height: '100%', background: 'rgba(128,128,128,0.42)' } })
                  ]
                : [
                    h('div', { key: 'used', style: { width: usedW + '%', height: '100%', background: tone } }),
                    h('div', { key: 'res', style: { width: resW + '%', height: '100%', background: 'rgba(128,128,128,0.42)' } })
                  ]
              var barArgs = ['div', { style: Object.assign({}, S.progressOuter, { display: 'flex', height: 9 }) }].concat(barKids)
              barArgs.push(h('div', { style: { flex: '1 1 auto', height: '100%' } }))
              return h('div', null,
                h('div', { style: S.metricRow },
                  h('div', { style: S.metric }, h('div', { style: Object.assign({}, S.metricVal, { color: tone }) }, fmtTokens(b.used)), h('div', { style: S.metricLab }, '已用 · ' + (Number(b.usedPct) || 0) + '%')),
                  h('div', { style: S.metric }, h('div', { style: S.metricVal }, fmtTokens(b.remaining)), h('div', { style: S.metricLab }, '还能用')),
                  h('div', { style: S.metric }, h('div', { style: S.metricVal }, fmtTokens(b.reserved)), h('div', { style: S.metricLab }, '给回答预留')),
                  h('div', { style: S.metric }, h('div', { style: S.metricVal }, fmtTokens(b.total)), h('div', { style: S.metricLab }, '模型上限 · ' + (b.modelName || '运行时')))
                ),
                h.apply(null, barArgs),
                hasSections ? h('div', { style: Object.assign({}, S.hint, { marginTop: 5, display: 'flex', gap: 12, flexWrap: 'wrap' }) },
                  h('span', null, '系统 ' + fmtTokens(b.system)),
                  h('span', null, '历史 ' + fmtTokens(b.history)),
                  h('span', null, '工具 ' + fmtTokens(b.tools)),
                  h('span', null, '回答 ' + fmtTokens(b.reserved))
                ) : null,
                h('div', { style: Object.assign({}, S.hint, { marginTop: 6 }) }, hint),
                b.advice ? h('div', { style: { marginTop: 6, fontSize: 11.5, color: BAD, lineHeight: 1.55 } }, b.advice) : null
              )
            }())
          ),
          h(Card, { title: '插件内部连接', sub: 'Harness 通过这个本地地址调用模型；插件会自动启停模型并转发回复。' },
            h('div', { style: S.row },
              h(Badge, { color: snap.gateway.running ? GOOD : BAD, bg: snap.gateway.running ? tint(C.success,10) : tint(C.danger,10) }, snap.gateway.running ? '正常' : '未启动'),
              h('span', { style: S.code }, snap.gateway.baseURL || '—'),
              h('button', { type: 'button', style: S.btn, onClick: function () { copyText(snap.gateway.baseURL || '', function (ok) { if (ok) run({ action: 'snapshot' }).catch(function () {}) }) } }, '复制'),
              h('button', { type: 'button', style: S.btn, onClick: function () { run({ action: 'gatewayRestart' }, '内部连接已重启').catch(function () {}) } }, '重启连接')
            ),
            h('div', { style: S.hint }, '只在本机内部使用，外部访问不到；累计请求 ' + (snap.gateway.requests || 0) + ' 次。')
          ),
          h(Card, { title: '实时日志', sub: '最近 200 行。', extra: h('button', { type: 'button', style: S.btnGhost, onClick: refreshLogs }, '刷新') },
            logs && logs.length ? h('pre', { style: Object.assign({}, S.code, { maxHeight: 260, overflow: 'auto', whiteSpace: 'pre-wrap', margin: 0 }) }, logs.slice(-80).join('\n')) : h('div', { style: S.hint }, '暂无日志。')
          )
        )
      )
    }

    function HarnessPage(props) {
      var snap = props.snap
      var run = props.run
      var go = props.go
      var hs = snap.harness || {}
      var models = snap.models || []
      var [modelId, setModelId] = React.useState(hs.defaultModel || (models[0] && models[0].modelId) || '')
      var [effort, setEffort] = React.useState(hs.defaultReasoningEffort || snap.config.harness.reasoningEffort || 'medium')
      var auto = Boolean(snap.config.harness.autoConnect)
      React.useEffect(function () {
        if (hs.defaultModel) setModelId(hs.defaultModel)
      }, [hs.defaultModel])
      return h('div', null,
        h(SubHeader, { title: '接入 Harness', sub: '把本地模型加进 Harness 的模型列表，密钥自动填好。', onBack: function () { go('root') } }),
        h('div', { style: { display: 'flex', flexDirection: 'column', gap: 12 } },
          h(Card, { title: '连接状态', extra: h(Badge, { color: hs.configured ? GOOD : MUTED, bg: hs.configured ? tint(C.success,10) : 'transparent' }, hs.configured ? '已接入' : '未接入') },
            h('div', { style: S.metricRow },
              h('div', { style: S.metric }, h('div', { style: S.metricVal }, hs.modelCount || 0), h('div', { style: S.metricLab }, '模型列表里的本地模型')),
              h('div', { style: S.metric }, h('div', { style: S.metricVal }, hs.isLocalDefault ? '是' : '否'), h('div', { style: S.metricLab }, '是否默认模型')),
              h('div', { style: S.metric }, h('div', { style: S.metricVal }, hs.defaultReasoningEffort || '—'), h('div', { style: S.metricLab }, '默认思考档'))
            ),
            h('div', { style: S.code }, '内部标识：' + (hs.providerId || 'local-llm') + ' · 地址：' + (hs.baseURL || snap.gateway.baseURL || '—')),
            h('div', { style: S.hint }, '访问密钥由插件自动生成并放进 Harness；你不需要在设置页手动添加任何提供商。'),
            h('div', { style: Object.assign({}, S.row, { justifyContent: 'space-between' }) },
              h('div', null, h('div', { style: { fontSize: 12.5, fontWeight: 620 } }, '自动更新模型列表'), h('div', { style: S.hint }, '下载、导入或删除模型后，Harness 的列表会自动跟着变。')),
              h(Toggle, { on: auto, onChange: function (v) { run({ action: 'patch', patch: { harness: { autoConnect: v } } }, v ? '已开启自动更新' : '已关闭自动更新').catch(function () {}) } })
            ),
            h('div', { style: S.row },
              h('button', { type: 'button', style: S.btnMain, onClick: function () { run({ action: 'harnessSync', force: true }, '已同步到 Harness').catch(function () {}) } }, '立即更新模型列表'),
              h('button', { type: 'button', style: S.btn, onClick: function () { run({ action: 'gatewayRestart' }, '内部连接已重启').catch(function () {}) } }, '重启内部连接')
            ),
            hs.lastError ? h('div', { style: { color: BAD, fontSize: 11.5 } }, hs.lastError) : null
          ),
          h(Card, { title: '设为默认模型', sub: '设置后新对话会直接使用本地模型；模型下拉底部会显示“模型名 + 思考档”。' },
            h('div', { style: S.row },
              h('select', { style: Object.assign({}, S.select, { flex: '1 1 240px' }), value: modelId, onChange: function (e) { setModelId(e.target.value) } },
                models.length ? models.map(function (m) { return h('option', { key: m.modelId, value: m.modelId }, m.familyName + ' · ' + m.label) }) : h('option', { value: '' }, '（先下载模型）')
              ),
              h('select', { style: S.select, value: effort, onChange: function (e) { setEffort(e.target.value) } },
                h('option', { value: 'off' }, '不思考'),
                h('option', { value: 'low' }, '想一点'),
                h('option', { value: 'medium' }, '正常思考'),
                h('option', { value: 'high' }, '认真思考')
              ),
              h('button', { type: 'button', style: S.btnMain, disabled: !modelId, onClick: function () {
                run({ action: 'setDefault', modelId: modelId, reasoningEffort: effort }, '已设为默认模型').catch(function () {})
              } }, '设为默认')
            ),
            hs.prevDefault ? h('div', { style: S.row },
              h('span', { style: S.hint }, '原来的默认模型：' + hs.prevDefault.provider + ' / ' + hs.prevDefault.model),
              h('button', { type: 'button', style: S.btn, onClick: function () { run({ action: 'restoreDefault' }, '已恢复原来的默认模型').catch(function () {}) } }, '恢复原来的默认')
            ) : null
          ),
          h(Card, { title: 'Harness 模型列表里会看到什么', sub: '插件会替你完成注册；不需要手动配置提供商。' },
            (hs.modelIds || []).length ? hs.modelIds.map(function (id) {
              var m = models.filter(function (x) { return x.modelId === id })[0]
              return h('div', { key: id, style: { display: 'flex', gap: 8, alignItems: 'center', padding: '6px 0', borderBottom: '1px solid ' + LINE_SOFT } },
                h(Icon, { name: 'check', size: 14, style: { color: GOOD } }),
                h('span', { style: { fontSize: 12.5, fontWeight: 620 } }, m ? m.familyName + ' · ' + m.label : id),
                h(Badge, null, '不思考 / 想一点 / 正常 / 认真'),
                h('span', { style: S.hint }, m ? m.modelId : '')
              )
            }) : h('div', { style: S.hint }, '还没有模型。下载或导入后，这里会出现模型列表。'),
            h('div', { style: S.hint }, '在 Harness 的模型选择器里，分组名是「本地模型」；每个模型后面可以选思考档。')
          ),
          h(Card, { title: '为什么不用填访问密钥', sub: '' },
            h('div', { style: S.hint },
              '插件只在本机内部通信；它会自动生成一份本地密钥，',
              '同时写入 Harness 和本地模型服务。你不需要在设置页手动填写。'
            )
          )
        )
      )
    }

    function PluginUpdateCard(props) {
      var snap = props.snap
      var run = props.run
      var pu = snap.pluginUpdate || {}
      var s = React.useState(pu)
      var st = s[0]
      var setSt = s[1]
      var u = React.useState(pu.url || '')
      var url = u[0]
      var setUrl = u[1]
      var b = React.useState(false)
      var busy = b[0]
      var setBusy = b[1]
      React.useEffect(function () {
        setSt(snap.pluginUpdate || {})
        setUrl((snap.pluginUpdate && snap.pluginUpdate.url) || '')
      }, [snap.pluginUpdate && snap.pluginUpdate.checkedAt, snap.pluginUpdate && snap.pluginUpdate.available])
      function syncBadge(next) {
        window.__dslPluginUpdateAvailable = Boolean(next && next.available)
        if (window.__dslDecoratePluginBadge) window.__dslDecoratePluginBadge()
      }
      function check() {
        setBusy(true)
        run({ action: 'pluginUpdateCheck' }).then(function (j) {
          if (j) { setSt(j); syncBadge(j) }
        }).catch(function () {}).finally(function () { setBusy(false) })
      }
      function apply() {
        setBusy(true)
        run({ action: 'pluginUpdateApply' }, '更新已安装，重启 Harness 后生效').then(function (j) {
          if (j) {
            setSt(function (old) { return Object.assign({}, old, { pendingRestart: true, latest: j.version || old.latest }) })
            syncBadge({ available: false })
          }
        }).catch(function () {}).finally(function () { setBusy(false) })
      }
      function saveUrl() {
        setBusy(true)
        run({ action: 'pluginUpdateSetUrl', url: url }, '更新源已保存').then(function (j) {
          if (j && j.status) { setSt(j.status); syncBadge(j.status) }
        }).catch(function () {}).finally(function () { setBusy(false) })
      }
      var hasUrl = Boolean(st.url)
      var available = Boolean(st.available)
      var pending = Boolean(st.pendingRestart)
      var statusText = st.error ? st.error : pending ? '已安装 v' + (st.latest || '') + '，重启 Harness 后生效' : available ? '发现新版本 v' + (st.latest || '') : st.latest ? '已是最新版本' : hasUrl ? '尚未检查' : '未配置更新源'
      var tone = st.error ? '#c4473a' : available ? BRAND : GOOD
      return h(Card, { title: '插件在线更新', sub: '从更新地址检查新版本；下载后校验文件完整性，再覆盖插件，旧版本会自动备份。' },
        h('div', { style: S.metricRow },
          h('div', { style: S.metric }, h('div', { style: S.metricVal }, 'v' + versionText(st.current || snap.version)), h('div', { style: S.metricLab }, '当前版本')),
          h('div', { style: S.metric }, h('div', { style: S.metricVal, color: tone }, st.latest ? 'v' + st.latest : '—'), h('div', { style: S.metricLab }, '最新版本')),
          h('div', { style: S.metric }, h('div', { style: S.metricVal, color: tone, fontSize: 15 }, pending ? '重启后生效' : available ? '可以更新' : st.error ? '检查失败' : '已是最新'), h('div', { style: S.metricLab }, '状态'))
        ),
        h('div', { style: Object.assign({}, S.hint, { color: tone, marginTop: 2 }) }, statusText),
        st.checkedAt ? h('div', { style: S.hint }, '上次检查：' + new Date(st.checkedAt).toLocaleString()) : null,
        (st.notes && st.notes.length) ? h('div', { style: Object.assign({}, S.code, { marginTop: 5 }) }, st.notes.map(function (n) { return '· ' + n }).join('\n')) : null,
        h('div', { style: Object.assign({}, S.row, { marginTop: 8 }) },
          h('input', { style: S.input, value: url, onChange: function (e) { setUrl(e.target.value) }, placeholder: 'https://…/update.json（更新地址）' }),
          h('button', { type: 'button', style: S.btn, disabled: busy, onClick: saveUrl }, '保存更新地址')
        ),
        h('div', { style: S.row },
          h('button', { type: 'button', style: S.btn, disabled: busy || !hasUrl, onClick: check }, busy ? '检查中…' : '检查更新'),
          h('button', { type: 'button', style: Object.assign({}, S.btnMain, { opacity: (available && !pending) ? 1 : 0.5 }), disabled: busy || !available || pending, onClick: apply }, busy ? '处理中…' : pending ? '等待重启' : '下载并安装')
        ),
        h('div', { style: S.hint }, '更新只会替换插件自己的程序文件；模型、配置、日志和下载任务都在数据目录里，不受影响。')
      )
    }

    // ---------- 显示与无障碍（C10） ----------
    function readDisplayFlag(key) {
      try { return window.localStorage.getItem(key) === '1' } catch (e) { return false }
    }
    function applyDisplayFlag(key, cls, on) {
      try {
        if (on) window.localStorage.setItem(key, '1')
        else window.localStorage.removeItem(key)
      } catch (e) {}
      try { document.documentElement.classList.toggle(cls, Boolean(on)) } catch (e) {}
    }
    function DisplayPage(props) {
      var go = props.go
      var large = React.useState(readDisplayFlag('dsl-display-large'))
      var contrast = React.useState(readDisplayFlag('dsl-display-contrast'))
      var motion = React.useState(readDisplayFlag('dsl-display-reduce-motion'))
      React.useEffect(function () {
        applyDisplayFlag('dsl-display-large', 'dsl-large', large[0])
        applyDisplayFlag('dsl-display-contrast', 'dsl-contrast', contrast[0])
        applyDisplayFlag('dsl-display-reduce-motion', 'dsl-reduce-motion', motion[0])
      }, [large[0], contrast[0], motion[0]])
      var rows = [
        ['大字号模式', '整体放大 15%；1280×720 仍不横向溢出', large],
        ['高对比模式', '加深边框、去掉浅灰文字', contrast],
        ['减少动画', '关闭位移/缩放与长动画，只保留必要反馈', motion],
      ]
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 14 } },
        h(SubHeader, { title: '显示与无障碍', sub: '键盘、焦点、字号与对比度；设置只保存在本机浏览器。', onBack: function () { go('root') } }),
        h(Card, { title: '显示', sub: '改完立即生效，不需要重启模型。' },
          rows.map(function (r) {
            return h('div', { key: r[0], style: S.row },
              h('span', { style: { flex: '1 1 240px' } }, h('b', null, r[0]), h('div', { style: S.hint }, r[1])),
              h(Toggle, { on: r[2][0], onChange: r[2][1] })
            )
          })
        ),
        h(Card, { title: '键盘与屏幕阅读器', sub: '不依赖鼠标也能完成主要流程。' },
          h('div', { style: S.hint }, 'Tab / Shift+Tab：按视觉顺序移动焦点；Enter / Space：触发按钮。'),
          h('div', { style: S.hint }, 'Esc：关闭当前提示或返回上一层（设置页内）。'),
          h('div', { style: S.hint }, '开关使用 role="switch" + aria-checked；动态提示使用 aria-live="polite"。'),
          h('div', { style: S.hint }, '焦点环统一 2px，offset 2px，不会被卡片 overflow 裁掉。')
        ),
        h(Card, { title: '数字、日期与语言', sub: '统一单位与相对时间，避免 1.2G / 1.2 GB 混用。' },
          h('div', { style: S.hint }, '容量：' + fmtBytes(1288490188) + '；速度：12.3 MB/s；时长：4 分 12 秒。'),
          h('div', { style: S.hint }, '相对时间：3 分钟前；超过 7 天显示具体日期。'),
          h('div', { style: S.row },
            h(Field, { label: '界面语言' }, h('select', { style: S.select, defaultValue: 'zh', disabled: true },
              h('option', { value: 'zh' }, '简体中文'),
              h('option', { value: 'en' }, 'English（翻译进行中）')
            ))
          ),
          h('div', { style: S.hint }, '英文词条仍在补齐；当前只保证中文界面完整，不做半截翻译。')
        ),
        h(Card, { title: 'RTL 预留', sub: '为阿拉伯语等从右到左语言预留。' },
          h('div', { style: S.hint }, '布局使用 flex 与逻辑顺序；根节点设置 dir="rtl" 时文字右对齐、返回箭头镜像。'),
          h('button', { type: 'button', style: S.btnGhost, onClick: function () {
            try {
              var root = document.documentElement
              root.setAttribute('dir', root.getAttribute('dir') === 'rtl' ? 'ltr' : 'rtl')
            } catch (e) {}
          } }, '切换 RTL 预览')
        )
      )
    }

    // ---------- 隐私与数据（1000 点 A10 / B9 收口） ----------
    function PrivacyPage(props) {
      var snap = props.snap
      var run = props.run
      var go = props.go
      var privacy = (snap.config && snap.config.privacy) || {}
      var lab = (snap.config && snap.config.lab) || {}
      var state = React.useState(null)
      var data = state[0]
      var setData = state[1]
      var errState = React.useState('')
      var err = errState[0]
      var setErr = errState[1]
      var passState = React.useState('')
      var pass = passState[0]
      var setPass = passState[1]
      var restoreState = React.useState('')
      var restoreFile = restoreState[0]
      var setRestoreFile = restoreState[1]
      var retainState = React.useState({ logs: String(privacy.retention && privacy.retention.logs || 0), media: String(privacy.retention && privacy.retention.media || 0) })
      var retain = retainState[0]
      var setRetain = retainState[1]
      var msgState = React.useState('')
      var msg = msgState[0]
      var setMsg = msgState[1]
      var [busy, setBusy] = React.useState(false)

      function load() {
        return request({ action: 'privacySnapshot' }).then(function (j) {
          if (j && j.ok !== false) setData(j)
          else setErr((j && j.error) || '读取失败')
        }).catch(function (e) { setErr(e.message || String(e)) })
      }
      React.useEffect(function () { load() }, [])

      function setFlag(key, value, label) {
        var patch = {}
        patch[key] = value
        setBusy(true)
        run({ action: 'patch', patch: { privacy: patch } }, label || '已保存').then(function () { return load() }).finally(function () { setBusy(false) })
      }
      function cleanCache() {
        if (!window.confirm('只清理缓存、临时文件与日志；模型和生成物不会动。继续？')) return
        run({ action: 'privacyCleanCache' }, '缓存已清理').then(function (j) {
          setMsg('已清理 ' + (j.removedFiles || 0) + ' 项，释放 ' + fmtBytes(j.removedBytes || 0))
          return load()
        }).catch(function () {})
      }
      function backup() {
        if (String(pass).length < 4) { setErr('备份口令至少 4 位'); return }
        run({ action: 'privacyBackup', passphrase: pass }, '备份已生成').then(function (j) {
          setMsg('备份：' + (j.file || ''))
          setErr('')
        }).catch(function () {})
      }
      function migrate() {
        run({ action: 'privacyMigrate', save: true }, '迁移包已生成').then(function (j) {
          setMsg('迁移包：' + (j.file || '') + '（不含模型与密钥）')
        }).catch(function () {})
      }
      function restore() {
        if (!restoreFile) { setErr('请填写备份文件路径'); return }
        run({ action: 'privacyRestore', file: restoreFile, passphrase: pass }, '备份已解密').then(function (j) {
          setMsg('备份内容：' + JSON.stringify(j.payload && j.payload.config || {}).slice(0, 120) + '…')
        }).catch(function () {})
      }
      function exportAudit() {
        run({ action: 'privacyAudit', format: 'csv', limit: 500 }, '审计已导出').then(function (j) {
          setMsg('审计 CSV：' + (j.file || ''))
        }).catch(function () {})
      }
      function applyRetention() {
        if (!window.confirm('将按保留天数删除日志/生成物，删除后不可恢复。继续？')) return
        run({ action: 'privacyRetentionApply' }, '保留策略已执行').then(function (j) {
          setMsg('候选 ' + (j.candidates || 0) + ' 个，删除 ' + (j.removed || 0) + ' 个')
          return load()
        }).catch(function () {})
      }
      function openPath(p) { run({ action: 'openFolder', path: p }, '').catch(function () {}) }

      var zones = (data && data.usage && data.usage.zones) || []
      var posture = (data && data.posture) || {}
      var policy = (data && data.policy) || {}
      var statement = (data && data.statement) || []
      var audits = (data && data.audit) || []
      var net = (data && data.netAudit) || []

      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 14 } },
        h(SubHeader, { title: '隐私与数据', sub: '看清本机存了什么、哪些会出网；清理、备份、擦除都在这里。', onBack: function () { go('root') } }),
        h('div', { 'aria-live': 'polite', style: S.hint }, msg || (err ? '读取失败：' + err : '数据来自真实磁盘扫描，不估算。')),

        h(Card, { title: '数据占用', sub: '只统计本机目录；不跟随符号链接。', extra: h('button', { type: 'button', style: S.btnGhost, onClick: load }, '刷新') },
          zones.length ? zones.map(function (z) {
            return h('div', { key: z.id, style: S.row },
              h('span', { style: { minWidth: 96, fontWeight: 600 } }, z.label),
              h('span', { style: S.hint }, fmtBytes(z.bytes) + ' · ' + (z.files || 0) + ' 个文件'),
              h('button', { type: 'button', style: S.btnGhost, onClick: function () { openPath((z.paths || [])[0] || '') } }, '打开'),
              z.id === 'cache' || z.id === 'logs' ? h('button', { type: 'button', style: S.btnGhost, onClick: cleanCache }, z.id === 'logs' ? '清日志' : '清缓存') : null
            )
          }) : h('div', { style: S.hint }, '正在扫描…'),
          h('div', { style: S.divider }),
          h('div', { style: S.row },
            h('b', null, '合计 ' + fmtBytes((data && data.usage && data.usage.totalBytes) || 0)),
            h('button', { type: 'button', style: S.btnGhost, onClick: function () { run({ action: 'privacyInventory', save: true }, '数据清单已导出').then(function (j) { setMsg('清单：' + (j.file || '')) }).catch(function () {}) } }, '导出数据清单')
          )
        ),

        h(Card, { title: '开关', sub: '默认保守；改完立即写入配置。' },
          h('div', { style: S.row },
            h('span', { style: { flex: '1 1 220px' } }, h('b', null, '隐私模式'), h('div', { style: S.hint }, '不落盘请求正文与生成参数历史')),
            h(Toggle, { on: privacy.privacyMode === true, onChange: function (v) { setFlag('privacyMode', v, v ? '隐私模式已开启' : '隐私模式已关闭') } })
          ),
          h('div', { style: S.row },
            h('span', { style: { flex: '1 1 220px' } }, h('b', null, '只读模式'), h('div', { style: S.hint }, '禁写、禁下载、禁启动；关闭时需先解除')),
            h(Toggle, { on: lab.readOnly === true, onChange: function (v) {
              run({ action: 'patch', patch: { lab: { readOnly: v } } }, v ? '只读模式已开启' : '只读模式已关闭').catch(function () {})
            } })
          ),
          h('div', { style: S.row },
            h('span', { style: { flex: '1 1 220px' } }, h('b', null, '完全离线'), h('div', { style: S.hint }, '禁下载、禁更新、禁目录刷新')),
            h(Toggle, { on: privacy.offlineOnly === true || (snap.config.supply && snap.config.supply.offlineOnly === true), onChange: function (v) { setFlag('offlineOnly', v, v ? '已进入完全离线' : '已恢复联网') } })
          ),
          h('div', { style: S.row },
            h('span', { style: { flex: '1 1 220px' } }, h('b', null, 'AI 生成标识'), h('div', { style: S.hint }, '生成图/视频写入 AI-generated 元数据')),
            h(Toggle, { on: privacy.aiMark !== false, onChange: function (v) { setFlag('aiMark', v) } })
          ),
          h('div', { style: S.row },
            h('span', { style: { flex: '1 1 220px' } }, h('b', null, '未成年人模式'), h('div', { style: S.hint }, '限制生成类功能、启用敏感词提示')),
            h(Toggle, { on: privacy.minorMode === true, onChange: function (v) {
              if (v && !window.confirm('将限制生成类功能并启用敏感词提示，确认开启？')) return
              setFlag('minorMode', v, v ? '未成年人模式已开启' : '已关闭')
            } })
          ),
          h('div', { style: S.row },
            h('span', { style: { flex: '1 1 220px' } }, h('b', null, '遥测'), h('div', { style: S.hint }, (policy.telemetry && policy.telemetry.reason) || '默认关闭')),
            h(Toggle, { on: false, disabled: true, onChange: function () {} })
          ),
          h('div', { style: S.row },
            h('span', { style: { flex: '1 1 220px' } }, h('b', null, '敏感词提示'), h('div', { style: S.hint }, privacy.sensitiveFilter ? '已开启，只提示不阻断' : '默认关闭')),
            h(Toggle, { on: privacy.sensitiveFilter === true, onChange: function (v) { setFlag('sensitiveFilter', v) } })
          )
        ),

        h(Card, { title: '保留与清理', sub: '0 表示永久保留；到期只删日志/生成物。' },
          h('div', { style: S.row },
            h(Field, { label: '日志保留天数' }, h('input', { style: S.input, type: 'number', min: 0, max: 3650, value: retain.logs, onChange: function (e) { setRetain(Object.assign({}, retain, { logs: e.target.value })) } })),
            h(Field, { label: '生成物保留天数' }, h('input', { style: S.input, type: 'number', min: 0, max: 3650, value: retain.media, onChange: function (e) { setRetain(Object.assign({}, retain, { media: e.target.value })) } }))
          ),
          h('div', { style: S.row },
            h('button', { type: 'button', style: S.btn, onClick: function () {
              run({ action: 'patch', patch: { privacy: { retention: { logs: Number(retain.logs) || 0, media: Number(retain.media) || 0 } } } }, '保留策略已保存').catch(function () {})
            } }, '保存策略'),
            h('button', { type: 'button', style: S.btnGhost, onClick: applyRetention }, '立即执行一次')
          ),
          h('div', { style: S.hint }, '删除前会列出候选数量；不做覆写时按普通删除处理。')
        ),

        h(Card, { title: '备份与迁移', sub: '备份加密，含配置/审计/压缩记录/模型清单，不含模型权重。' },
          h(Field, { label: '口令（≥4 位）' }, h('input', { style: S.input, type: 'password', value: pass, onChange: function (e) { setPass(e.target.value) }, placeholder: '只在本机使用，不上传' })),
          h('div', { style: S.row },
            h('button', { type: 'button', style: S.btnMain, onClick: backup }, '生成加密备份'),
            h('button', { type: 'button', style: S.btnGhost, onClick: migrate }, '导出迁移包'),
            h('button', { type: 'button', style: S.btnGhost, onClick: exportAudit }, '导出审计 CSV')
          ),
          h('div', { style: S.divider }),
          h(Field, { label: '恢复备份' }, h('input', { style: S.input, value: restoreFile, onChange: function (e) { setRestoreFile(e.target.value) }, placeholder: 'data\\backups\\backup-….dslbackup' })),
          h('button', { type: 'button', style: S.btn, onClick: restore }, '解密并预览'),
          h('div', { style: S.hint }, '恢复只返回内容预览，不会直接覆盖当前配置；写回需你手动确认。')
        ),

        h(Card, { title: '安全状态', sub: '监听范围、权限与请求体上限。' },
          h('div', { style: S.row }, h('span', { style: { minWidth: 96 } }, '局域网'), h(Pill, { color: posture.lan && posture.lan.exposed ? WARN : GOOD, bg: 'transparent' }, posture.lan ? (posture.lan.exposed ? '已暴露' : '仅回环') : '未知'), h('span', { style: S.hint }, (posture.lan && posture.lan.reason) || '')),
          h('div', { style: S.row }, h('span', { style: { minWidth: 96 } }, '运行权限'), h('span', { style: S.hint }, posture.privilege ? posture.privilege.note : '未知')),
          h('div', { style: S.row }, h('span', { style: { minWidth: 96 } }, '请求体上限'), h('span', { style: S.hint }, fmtBytes(posture.bodyLimitBytes || 0))),
          h('div', { style: S.row }, h('span', { style: { minWidth: 96 } }, '数据目录'), h('span', { style: S.code }, (snap.config && snap.config.dataDir) || '…'), h('button', { type: 'button', style: S.btnGhost, onClick: function () { run({ action: 'privacyHarden' }, '权限已收紧').catch(function () {}) } }, '收紧权限'))
        ),

        h(Card, { title: '隐私说明', sub: '哪些在本机、哪些会出网。' },
          statement.map(function (s) {
            return h('div', { key: s.area, style: { padding: '6px 0', borderBottom: '1px solid ' + LINE_SOFT } },
              h('b', null, s.area),
              h('div', { style: S.hint }, '本机：' + s.local),
              h('div', { style: S.hint }, '出网：' + s.network)
            )
          })
        ),

        h(Card, { title: '最近审计 / 出网', sub: '审计不可关闭；出网只记域名、用途与字节数。' },
          h('div', { style: S.row }, h('b', null, '审计'), h('button', { type: 'button', style: S.btnGhost, onClick: exportAudit }, '导出 CSV')),
          audits.slice(0, 8).map(function (a, i) {
            return h('div', { key: 'a' + i, style: S.hint }, fmtRelativeTime(a.at) + ' · ' + (a.event || '') + ' · ' + (a.ip || 'loopback'))
          }),
          h('div', { style: S.divider }),
          h('b', null, '出网'),
          net.slice(0, 8).map(function (n, i) {
            return h('div', { key: 'n' + i, style: S.hint }, fmtRelativeTime(n.at) + ' · ' + (n.host || '') + ' · ' + (n.purpose || '') + ' · ' + fmtBytes(n.bytes || 0))
          }),
          !audits.length && !net.length ? h('div', { style: S.hint }, '还没有记录。') : null
        ),

        h(Card, { title: '第三方许可', sub: '随包发布；模型权重许可以下载仓库为准。' },
          h('button', { type: 'button', style: S.btnGhost, onClick: function () { run({ action: 'privacyThirdParty' }, '').then(function (j) { setMsg('第三方组件 ' + (j.items || []).length + ' 项，详见 docs/THIRD_PARTY_NOTICES.md') }).catch(function () {}) } }, '查看清单')
        )
      )
    }

    function AboutPage(props) {
      var snap = props.snap
      var run = props.run
      var go = props.go
      return h('div', null,
        h(SubHeader, { title: '关于', sub: '一个把 AI 装进自己电脑的本地模型插件。', onBack: function () { go('root') } }),
        h('div', { style: { display: 'flex', flexDirection: 'column', gap: 12 } },
          h(Card, { title: '本地模型', sub: 'DeepSeek Harness 插件 · 数据默认留在这台电脑' },
            h('div', { style: S.metricRow },
              h('div', { style: S.metric }, h('div', { style: S.metricVal }, 'v' + versionText(snap.version)), h('div', { style: S.metricLab }, '版本')),
              h('div', { style: S.metric }, h('div', { style: S.metricVal }, 'MIT'), h('div', { style: S.metricLab }, '开源许可')),
              h('div', { style: S.metric }, h('div', { style: S.metricVal }, snap.modelCount || 0), h('div', { style: S.metricLab }, '已下载模型'))
            ),
            h('div', { style: S.code }, '插件位置：' + (snap.configPath || '').replace(/config\.json$/, '')),
            h('div', { style: S.code }, '数据位置：' + (snap.dataDir || '')),
            h('div', { style: S.code }, '配置文件：' + (snap.configPath || '')),
            h('div', { style: S.row },
              h('button', { type: 'button', style: S.btn, onClick: function () { run({ action: 'openFolder', path: snap.dataDir }, '已打开数据文件夹').catch(function () {}) } }, '打开数据文件夹'),
              h('button', { type: 'button', style: S.btn, onClick: function () { run({ action: 'openFolder', path: snap.config.modelsDir }, '已打开模型文件夹').catch(function () {}) } }, '打开模型文件夹')
            )
          ),
          h(PluginUpdateCard, { snap: snap, run: run }),
          h(Card, { title: '用到的开源项目', sub: '' },
            h('div', { style: S.hint },
              'llama.cpp（MIT）· DeepSeek Harness 接口适配 · Node.js 自带网络和文件模块。',
              '模型文件来自各自的 HuggingFace 仓库，许可按原仓库；插件本身不附带模型。'
            )
          )
        )
      )
    }

    // 图5 的插件列表是宿主页面，插件无法直接改宿主状态；这里在自己的插件行旁
    // 注入一个同款蓝色「可更新」徽标，点击仍由整行卡片接管，不影响宿主交互。
    ;(function () {
      var styleId = 'dsl-plugin-update-badge-style'
      if (!document.getElementById(styleId)) {
        var st = document.createElement('style')
        st.id = styleId
        st.textContent = [
          '[data-dsl-plugin-update-badge]{display:inline-flex;align-items:center;height:18px;',
          'padding:0 7px;margin-left:6px;border-radius:999px;background:rgba(77,107,254,.10);',
          'color:#4d6bfe;font-size:11px;font-weight:600;line-height:18px;white-space:nowrap;',
          'pointer-events:none;vertical-align:middle}',
        ].join('')
        document.head.appendChild(st)
      }
      function decorate() {
        var card = document.querySelector('li[data-plugin-package="dsh-plugin-local-llm"]')
        if (!card) return
        var existing = card.querySelector('[data-dsl-plugin-update-badge]')
        if (!window.__dslPluginUpdateAvailable) {
          if (existing) existing.remove()
          return
        }
        if (existing) return
        var badge = document.createElement('span')
        badge.setAttribute('data-dsl-plugin-update-badge', '')
        badge.textContent = '可更新'
        var titleNode = null
        var nodes = card.querySelectorAll('*')
        for (var i = 0; i < nodes.length; i++) {
          var el = nodes[i]
          if (el.children.length === 0 && el.textContent && el.textContent.trim() === '本地模型') { titleNode = el; break }
        }
        if (titleNode && titleNode.parentElement) titleNode.parentElement.insertBefore(badge, titleNode.nextSibling)
        else {
          card.style.position = 'relative'
          badge.style.position = 'absolute'
          badge.style.top = '12px'
          badge.style.right = '58px'
          card.appendChild(badge)
        }
      }
      window.__dslDecoratePluginBadge = decorate
      function refresh() {
        fetch(CONFIG_URL, { cache: 'no-store' })
          .then(function (r) { return r.json() })
          .then(function (j) {
            window.__dslPluginUpdateAvailable = Boolean(j && j.pluginUpdate && j.pluginUpdate.available)
            decorate()
          })
          .catch(function () {})
      }
      if (!window.__dslPluginBadgeWatcher) {
        window.__dslPluginBadgeWatcher = true
        var pending = false
        var obs = new MutationObserver(function () {
          if (pending) return
          pending = true
          requestAnimationFrame(function () { pending = false; decorate() })
        })
        if (document.body) obs.observe(document.body, { childList: true, subtree: true })
        else document.addEventListener('DOMContentLoaded', function () { obs.observe(document.body, { childList: true, subtree: true }) }, { once: true })
        document.addEventListener('visibilitychange', function () { if (!document.hidden) refresh() })
        setTimeout(refresh, 1200)
        setInterval(refresh, 10 * 60 * 1000)
      }
    })()

    // 页面级错误边界：子页哪怕遇到异常，也保留设置页框架并给出返回按钮，不再整块空白。
    class PageBoundary extends React.Component {
      constructor(props) {
        super(props)
        this.state = { error: null }
      }
      componentDidCatch(err) {
        var msg = err && (err.message || String(err))
        this.setState({ error: msg || '未知渲染错误' })
      }
      render() {
        if (this.state.error) {
          return h('div', { className: 'dsl-local-llm', style: S.page },
            h(Header, { snap: this.props.snap }),
            h(Card, { title: '页面加载失败', sub: '插件已拦截这次渲染错误，设置页没有消失。', extra: h(Badge, { color: BAD, bg: tint(C.danger,10) }, '已保护') },
              h('div', { style: S.code }, this.state.error),
              h('div', { style: S.row },
                h('button', { type: 'button', style: S.btnMain, onClick: function () { this.setState({ error: null }); this.props.onReset && this.props.onReset() }.bind(this) }, '返回首页'),
                h('button', { type: 'button', style: S.btn, onClick: function () { this.setState({ error: null }); this.props.onReload && this.props.onReload() }.bind(this) }, '重新读取状态')
              )
            )
          )
        }
        return this.props.children
      }
    }

    function LocalLlmSection(props) {
      var snapState = useSnapshot(5000)
      var snap = snapState.snap
      var error = snapState.error
      var reload = snapState.reload
      var t = React.useState(null)
      var toast = t[0]
      var setToast = t[1]
      var runner = useRunner(reload, setToast)
      var run = runner.run
      var v = React.useState('root')
      var view = v[0]
      var setView = v[1]
      function go(next) { setView(next) }

      // C10：浏览器级显示偏好跨页面生效；组件重新挂载时不丢。
      React.useEffect(function () {
        try {
          document.documentElement.classList.toggle('dsl-large', window.localStorage.getItem('dsl-display-large') === '1')
          document.documentElement.classList.toggle('dsl-contrast', window.localStorage.getItem('dsl-display-contrast') === '1')
          document.documentElement.classList.toggle('dsl-reduce-motion', window.localStorage.getItem('dsl-display-reduce-motion') === '1')
        } catch (e) {}
      }, [])

      React.useEffect(function () {
        if (!toast) return
        var timer = setTimeout(function () { setToast(null) }, 3200)
        return function () { clearTimeout(timer) }
      }, [toast])

      if (!snap) {
        return h('div', { className: 'dsl-local-llm', style: S.page },
          h(Header, { snap: { version: '1.0.0', runtime: { server: { status: 'stopped' } }, config: { modelsDir: '' } } }),
          h('div', { style: S.hint }, error ? '读取插件状态失败：' + error : '正在读取本机硬件和模型状态…')
        )
      }

      var page = null
      if (view === 'root') page = h(Landing, { snap: snap, go: go, run: run })
      else if (view === 'model') page = h(ModelLoadPage, { snap: snap, run: run, go: go })
      else if (view === 'importFile') page = h(ImportPage, { snap: snap, run: run, go: go, mode: 'file' })
      else if (view === 'importFolder') page = h(ImportPage, { snap: snap, run: run, go: go, mode: 'folder' })
      else if (view === 'download') page = h(DownloadPage, { snap: snap, run: run, go: go, toast: setToast })
      else if (view === 'media') page = h(MediaPage, { snap: snap, run: run, go: go })
      else if (view === 'mediaModels') page = h(MediaModelsPage, { snap: snap, run: run, go: go })
      else if (view === 'api') page = h(ApiServicePage, { snap: snap, run: run, go: go })
      else if (view === 'sources') page = h(SourcesPage, { snap: snap, run: run, go: go })
      else if (view === 'generation') page = h(GenerationPage, { snap: snap, run: run, go: go })
      else if (view === 'performance') page = h(PerformancePage, { snap: snap, run: run, go: go })
      else if (view === 'drivers') page = h(DriverPage, { snap: snap, run: run, go: go })
      else if (view === 'server') page = h(ServerPage, { snap: snap, run: run, go: go })
      else if (view === 'harness') page = h(HarnessPage, { snap: snap, run: run, go: go })
      else if (view === 'lab') page = h(LabPage, { snap: snap, run: run, go: go })
      else if (view === 'privacy') page = h(PrivacyPage, { snap: snap, run: run, go: go })
      else if (view === 'display') page = h(DisplayPage, { snap: snap, run: run, go: go })
      else if (view === 'about') page = h(AboutPage, { snap: snap, run: run, go: go })
      else page = h(Landing, { snap: snap, go: go })

      return h('div', { className: 'dsl-local-llm', style: S.page },
        h(PageBoundary, {
          key: view,
          snap: snap,
          onReset: function () { setView('root') },
          onReload: reload,
        }, page),
        h(Toast, { toast: toast, onClose: function () { setToast(null) } })
      )
    }

    // ---------- 2.0 实验室：基准 / 量化 / RAG / 重放 / 画廊 / 音频 / 工具演练 ----------
    function LabPage(props) {
      var snap = props.snap
      var run = props.run
      var go = props.go
      var lab = snap.lab || {}
      var settings = lab.settings || {}
      var [busy, setBusy] = React.useState('')
      var [out, setOut] = React.useState(null)
      var [err, setErr] = React.useState('')
      var [dir, setDir] = React.useState((lab.rag && lab.rag.dir) || '')
      var [repoDir, setRepoDir] = React.useState((lab.repomap && lab.repomap.dir) || '')
      var [query, setQuery] = React.useState('')
      var [quantInput, setQuantInput] = React.useState('')
      var [quantType, setQuantType] = React.useState('Q4_K_M')
      var [ggufInput, setGgufInput] = React.useState('')
      var [ggufOutput, setGgufOutput] = React.useState('')
      var [ggufMax, setGgufMax] = React.useState('4G')
      var [drillTools, setDrillTools] = React.useState('')
      var [drillPrompt, setDrillPrompt] = React.useState('读一下 README 并告诉我怎么启动')
      var [audioFile, setAudioFile] = React.useState('')
      var [srtFile, setSrtFile] = React.useState('')
      var [srtOffset, setSrtOffset] = React.useState('0')
      var [ttsText, setTtsText] = React.useState('这是本地 TTS 测试。')
      var [gallery, setGallery] = React.useState(lab.gallery || [])
      var [compareIds, setCompareIds] = React.useState('')

      function act(action, msg) {
        setErr('')
        setBusy(action.action || action.type || 'busy')
        return run(action, msg).then(function (r) {
          setOut(r)
          if (r && r.gallery) setGallery(r.gallery)
          return r
        }).catch(function (e) {
          setErr(e && e.message ? e.message : String(e))
          throw e
        }).finally(function () { setBusy('') })
      }
      function patchLab(patch, msg) { return act({ action: 'labPatch', patch: patch }, msg) }
      var q = lab.quantize || {}
      var g = lab.gguf || {}
      var kv = lab.kvSlots || {}
      var rag = lab.rag || {}
      var audio = lab.audio || {}
      var benchHistory = lab.benchHistory || []
      var replay = lab.replay || []
      var queue = lab.mediaQueue || {}
      var [galleryQuery, setGalleryQuery] = React.useState('')
      var [galleryFav, setGalleryFav] = React.useState(false)
      var spec = lab.specBench || {}

      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 12, '--dsl-card': '#ffffff' } },
        h(SubHeader, { title: '高级工具箱', sub: '测速、压缩、文档资料库、作品管理和诊断；所有结果都来自真实运行。', onBack: function () { go('root') } }),
        h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' } },
          ['测 · 速度 / 体检', '料 · 文档资料库', '产 · 压缩 / 拆分 / 作品 / 音频', '修 · 重放 / 开关 / 诊断'].map(function (x) {
            return h('span', { key: x, style: { padding: '4px 8px', borderRadius: 999, background: '#eef5ff', color: '#315b8a', fontSize: 11 } }, x)
          }),
          h('span', { style: { marginLeft: 'auto', fontSize: 11, color: '#5f7185' } }, (snap.version ? snap.version + ' · ' : '') + '真实运行')
        ),
        err ? h('div', { style: { color: C.danger, fontSize: 12 } }, err) : null,
        h(Card, { title: '测速与体检', sub: '用同一组问题连续跑，显示真实耗时和用量。', extra: h('span', { style: S.hint }, busy === 'benchRun' ? '测试中…' : '') },
          h('div', { style: S.row },
            h('button', { type: 'button', style: S.btnMain, disabled: Boolean(busy), onClick: function () { act({ action: 'benchRun', maxTokens: 256 }) } }, '测一次速度'),
            h('button', { type: 'button', style: S.btn, disabled: Boolean(busy), onClick: function () { act({ action: 'healthReport', skipBench: false }) } }, '给电脑做体检'),
            h('button', { type: 'button', style: S.btn, disabled: Boolean(busy), onClick: function () { act({ action: 'cardCreate' }) } }, '生成实测卡'),
            h('button', { type: 'button', style: S.btnGhost, disabled: Boolean(busy), onClick: function () { act({ action: 'costEstimate' }) } }, '算电费')
          ),
          benchHistory.length ? h('div', { style: S.hint }, '最近：' + benchHistory.slice(0, 3).map(function (b, i) {
            var prev = null
            for (var j = i + 1; j < benchHistory.length; j += 1) {
              if ((benchHistory[j].modelName || '') === (b.modelName || '')) { prev = benchHistory[j]; break }
            }
            var delta = prev && prev.avgTokensPerSec ? (b.avgTokensPerSec - prev.avgTokensPerSec) : null
            return (b.modelName || '') + ' ' + (b.avgTokensPerSec || 0) + ' tok/s' + (delta == null ? '' : (' (Δ ' + (delta >= 0 ? '+' : '') + delta.toFixed(1) + ')')) + ' · ' + b.prompts + ' 条'
          }).join('；')) : h('div', { style: S.hint }, '还没有跑分记录。'),
          h('div', { style: S.row },
            h('input', { style: Object.assign({}, S.input, { flex: '1 1 auto' }), placeholder: '对比测试：填两个以上模型名称，用逗号分开', value: compareIds, onChange: function (e) { setCompareIds(e.target.value) } }),
            h('button', { type: 'button', style: S.btn, disabled: Boolean(busy) || compareIds.split(',').filter(function (x) { return x.trim() }).length < 2, onClick: function () { act({ action: 'benchCompare', modelIds: compareIds.split(',').map(function (x) { return x.trim() }).filter(Boolean), maxTokens: 128 }) } }, '对比多个模型')
          ),
          out && out.compare ? h('div', { style: S.hint }, '最佳 ' + (out.compare.best || '无') + '\n' + out.compare.rows.map(function (r) { return r.modelId + ' · ' + (r.ok ? (r.avgTokensPerSec + ' 字/秒 · ' + r.avgLatencyMs + 'ms') : ('失败 ' + r.error)) }).join('\n')) : null,
          out && out.bench ? h('div', { style: S.hint }, '本次：' + out.bench.avgTokensPerSec + ' 字/秒 · 总共 ' + out.bench.totalMs + 'ms · 成功 ' + out.bench.ok + '/' + out.bench.prompts) : null,
          out && out.report ? h('div', { style: S.hint }, out.report.conclusion) : null,
          out && out.card ? h('div', null,
            h('div', { style: S.row },
              h('span', { style: S.hint }, '实测卡已保存：' + out.card.file),
              h('button', { type: 'button', style: S.btnGhost, onClick: function () {
                var url = '/api/local-llm/file?path=' + encodeURIComponent(out.card.file)
                fetch(url).then(function (r) { return r.blob() }).then(function (blob) {
                  var img = new Image()
                  img.onload = function () {
                    var c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight
                    var ctx = c.getContext('2d'); ctx.drawImage(img, 0, 0)
                    c.toBlob(function (b) {
                      var a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = 'dsh-实测卡.png'; a.click()
                    }, 'image/png')
                  }
                  img.src = URL.createObjectURL(blob)
                }).catch(function () {})
              } }, '导出 PNG'),
              h('button', { type: 'button', style: S.btnGhost, onClick: function () { try { navigator.clipboard.writeText(out.card.file) } catch (e) {} } }, '复制路径')
            ),
            h('img', { src: '/api/local-llm/file?path=' + encodeURIComponent(out.card.file), style: { width: '100%', maxWidth: 520, borderRadius: 10, marginTop: 8 } })
          ) : null,
          out && out.cost ? h('div', { style: S.hint }, '本地 ' + out.cost.localCost + ' 元 / 云 ' + out.cost.cloudCost + ' 元（生成 ' + out.cost.generationHours + 'h，待机 ' + out.cost.idleHours + 'h，' + out.cost.completionTokens + ' completion tokens）\n' + (out.cost.formula || '') + '\n假设：CPU ' + out.cost.assumptions.cpuTdpW + 'W · GPU ' + out.cost.assumptions.gpuW + 'W · 电价 ' + out.cost.assumptions.electricityPrice + ' 元/kWh · 云 ' + out.cost.assumptions.cloudPricePer1k + ' 元/1K') : null
        ),
        h(Card, { title: '快速切换缓存', sub: '在小模型之间切换时保留一个已加载的进程，换回来更快；容量受限，避免占太多内存。' },
          h('div', { style: S.hint }, (function () {
            var hot = snap.server && snap.server.hot
            var pool = (snap.server && snap.server.hotPool) || []
            var cap = (snap.server && snap.server.hotPoolCapacity) || 1
            if (!hot && !pool.length) return '当前没有保留的快速切换模型。'
            return '最多保留 ' + cap + ' 个 · 已保留 ' + (hot ? hot.modelName || hot.modelId : '无') +
              (pool.length ? ' · 另外 ' + pool.map(function (x) { return x.modelName || x.modelId }).join('、') : '')
          }()))
        ),
        h(Card, { title: '对话记忆存档', sub: '按模型分开保存；重启后可以手动恢复，超过上限会自动清理最旧的。' },
          h('div', { style: S.hint }, (kv.count || 0) + ' 个存档 · ' + Math.round((kv.totalBytes || 0) / 1048576) + 'MB / 上限 ' + Math.round((kv.capBytes || 2 * 1073741824) / 1048576) + 'MB' + (kv.overCap ? ' · 已超过上限' : '') + ' · ' + (kv.dir || '')),
          (kv.files || []).slice(0, 6).map(function (f) {
            return h('div', { key: f.path || f.name, style: S.row },
              h('span', { style: S.hint }, (f.model ? '[' + f.model + '] ' : '') + f.name + ' · ' + Math.round((f.bytes || 0) / 1048576) + 'MB'),
              h('button', { type: 'button', style: S.btnGhost, disabled: Boolean(busy), onClick: function () { act({ action: 'kvRestore', name: f.name, modelId: f.model || '' }) } }, '恢复')
            )
          }),
          h('button', { type: 'button', style: S.btnGhost, disabled: Boolean(busy) || !kv.count, onClick: function () { act({ action: 'kvClear' }) } }, '全部清空')
        ),
        h(Card, { title: '加速效果记录', sub: '记录不同模型、草稿模型和设置下的真实速度，用来判断某种加速方式值不值得开。' },
          spec.rows && spec.rows.length ? h('div', { style: S.hint }, spec.rows.slice(0, 4).map(function (r) { return (r.key || '') + ' → ' + (r.tokPerSec || '?') + ' 字/秒'; }).join('；')) : h('div', { style: S.hint }, '还没有记录。可以先测一次速度，再保存为结论。'),
          h('button', { type: 'button', style: S.btnGhost, disabled: Boolean(busy), onClick: function () {
            var last = benchHistory[0] || {}
            act({ action: 'specSave', row: { key: (last.modelName || '') + '|' + (last.backend || '') + '|' + (last.ctx || ''), tokPerSec: last.avgTokensPerSec || 0, at: new Date().toISOString(), note: '来自最近一次测速' } }, '已记录')
          } }, '把最近一次测速记为结论')
        ),
        h(Card, { title: '压缩模型（量化）', sub: '把模型文件压小一些，省内存和硬盘；不会覆盖原文件。' },
          h('div', { style: S.row },
            h('input', { style: Object.assign({}, S.input, { flex: '1 1 auto' }), placeholder: '选择要压缩的模型文件（.gguf 完整路径）', value: quantInput, onChange: function (e) { setQuantInput(e.target.value) } }),
            h('select', { style: S.select, value: quantType, onChange: function (e) { setQuantType(e.target.value) } }, (q.quantTypes || ['Q4_K_M']).map(function (t) { return h('option', { key: t, value: t }, t) }))
          ),
          h('div', { style: S.row },
            h('button', { type: 'button', style: S.btnMain, disabled: Boolean(busy) || !q.available || !quantInput.trim(), onClick: function () {
              if (!window.confirm('将压缩：\n' + quantInput + '\n输出写在同目录，不会覆盖原文件。继续？')) return
              act({ action: 'quantizeStart', input: quantInput, type: quantType, confirm: true })
            } }, q.available ? '开始压缩' : '当前运行引擎不带压缩工具'),
            h('button', { type: 'button', style: S.btn, disabled: Boolean(busy) || !q.job || q.job.status !== 'running', onClick: function () { act({ action: 'quantizeCancel' }) } }, '取消'),
            h('span', { style: S.hint }, q.job ? ((q.job.status === 'running' ? '进行中' : q.job.status === 'done' ? '已完成' : q.job.status === 'error' ? '失败' : q.job.status) + ' · ' + (q.job.lastLine || '') + ' · ' + Math.round((q.job.elapsedMs || 0) / 1000) + '秒' + (q.job.removedFiles ? ' · 已清理半成品 ' + Math.round((q.job.removedBytes || 0) / 1048576) + 'MB' : '')) : '没有任务')
          )
        ),
        h(Card, { title: '大模型文件拆分 / 合并', sub: '把过大的模型拆成几个小文件，或把分片重新合并；输出不会覆盖原文件。' },
          h('div', { style: S.row },
            h('input', { style: Object.assign({}, S.input, { flex: '1 1 auto' }), placeholder: '选择模型文件（合并时选 00001 那个分片）', value: ggufInput, onChange: function (e) { setGgufInput(e.target.value) } }),
            h('input', { style: Object.assign({}, S.input, { width: 94 }), placeholder: '每片 4G', value: ggufMax, onChange: function (e) { setGgufMax(e.target.value) } })
          ),
          h('input', { style: Object.assign({}, S.input, { width: '100%' }), placeholder: '输出文件或分片前缀（留空自动生成）', value: ggufOutput, onChange: function (e) { setGgufOutput(e.target.value) } }),
          h('div', { style: S.row },
            h('button', { type: 'button', style: S.btnMain, disabled: Boolean(busy) || !g.available || !ggufInput.trim(), onClick: function () {
              if (!window.confirm('将拆分：\n' + ggufInput + '\n每片 ' + ggufMax + '，输出写同目录。继续？')) return
              act({ action: 'ggufSplit', input: ggufInput, output: ggufOutput, maxSize: ggufMax, confirm: true })
            } }, g.available ? '拆分' : '当前运行引擎不带拆分工具'),
            h('button', { type: 'button', style: S.btn, disabled: Boolean(busy) || !g.available || !ggufInput.trim(), onClick: function () {
              if (!window.confirm('将合并：\n' + ggufInput + '\n输出写同目录。继续？')) return
              act({ action: 'ggufMerge', input: ggufInput, output: ggufOutput, confirm: true })
            } }, '合并'),
            h('button', { type: 'button', style: S.btnGhost, disabled: Boolean(busy) || !g.job || g.job.status !== 'running', onClick: function () { act({ action: 'ggufCancel' }) } }, '取消')
          ),
          g.job ? h('div', { style: S.hint }, (g.job.mode === 'merge' ? '合并' : '拆分') + ' · ' + (g.job.status === 'running' ? '进行中' : g.job.status === 'done' ? '已完成' : g.job.status === 'error' ? '失败' : g.job.status) + ' · ' + (g.job.lastLine || '') + ' · ' + Math.round((g.job.elapsedMs || 0) / 1000) + '秒' + (g.job.removedFiles ? ' · 已清理 ' + g.job.removedFiles + ' 个文件 / ' + Math.round((g.job.removedBytes || 0) / 1048576) + 'MB' : '')) : h('div', { style: S.hint }, '空闲')
        ),
        h(Card, { title: '文档资料库', sub: '把一个文件夹建成资料库，聊天时可以自动参考里面的内容；完全离线，不需要向量模型。' },
          h('div', { style: S.row },
            h('input', { style: Object.assign({}, S.input, { flex: '1 1 auto' }), placeholder: '要加入资料库的文件夹完整路径', value: dir, onChange: function (e) { setDir(e.target.value) } }),
            h('button', { type: 'button', style: S.btnMain, disabled: Boolean(busy) || !dir.trim(), onClick: function () { act({ action: 'ragBuild', dir: dir }, '资料库建好了') } }, '建立资料库')
          ),
          h('div', { style: S.hint }, rag.chunks ? ('已有 ' + rag.files + ' 个文件 / ' + rag.chunks + ' 段内容 · 索引 ' + Math.round((rag.indexBytes || 0) / 1048576 * 10) / 10 + 'MB · ' + (rag.updatedAt || '') + ' · 用时 ' + Math.round((rag.elapsedMs || 0) / 1000) + '秒' + (rag.truncated ? ' · 内容过多，只保留了前 ' + rag.maxChunks + ' 段' : '')) : '还没有资料库'),
          rag.filesList && rag.filesList.length ? h('div', { style: S.hint }, '文件：' + rag.filesList.slice(0, 12).join('、') + (rag.filesList.length > 12 ? ' 等 ' + rag.filesList.length + ' 个' : '')) : null,
          h('div', { style: S.hint }, '重建耗时参考：400 个文件大约 10–30 秒；超过 1 万段会截断。'),
          h('div', { style: S.row },
            h('input', { style: Object.assign({}, S.input, { flex: '1 1 auto' }), placeholder: '输入你要问的问题', value: query, onChange: function (e) { setQuery(e.target.value) } }),
            h('button', { type: 'button', style: S.btn, disabled: Boolean(busy) || !query.trim(), onClick: function () { act({ action: 'ragQuery', query: query }) } }, '在资料库里找')
          ),
          out && out.hits ? h('div', { style: S.hint }, out.hits.map(function (x) { return x.file + ':' + x.line + ' · ' + (x.preview || ''); }).join('\n')) : null,
          h('label', { style: S.hint }, h('input', { type: 'checkbox', checked: settings.ragAutoInject !== false, onChange: function (e) { patchLab({ rag: { autoInject: e.target.checked } }) } }), ' 聊天时自动带上资料库里的相关内容')
        ),
        h(Card, { title: '重放最近请求 / A-B 对比', sub: '保存成功的请求，可以重新发一遍，也可以对比两次速度。' },
          replay.length ? replay.slice(0, 5).map(function (r) {
            return h('div', { key: r.id, style: S.row },
              h('span', { style: S.hint }, (r.at || '').slice(0, 19) + ' · ' + (r.model || '') + ' · ' + r.messages + ' 条消息 / ' + r.tools + ' 个工具'),
              h('button', { type: 'button', style: S.btnGhost, disabled: Boolean(busy), onClick: function () { act({ action: 'replayRun', id: r.id }) } }, '再发一次')
            )
          }) : h('div', { style: S.hint }, '还没有记录；先发一轮对话再来。'),
          replay.length >= 2 ? h('button', { type: 'button', style: S.btn, disabled: Boolean(busy), onClick: function () { act({ action: 'replayCompare', a: replay[0].id, b: replay[1].id }) } }, '对比最近两次') : null,
          out && out.replay ? h('div', { style: S.hint }, 'HTTP ' + out.replay.result.status + ' · ' + out.replay.result.elapsedMs + 'ms · ' + (out.replay.result.content || '').slice(0, 160)) : null,
          out && out.compare ? h('div', { style: S.hint }, 'A ' + out.compare.a.elapsedMs + 'ms / B ' + out.compare.b.elapsedMs + 'ms · 相差 ' + out.compare.delta.elapsedMs + 'ms') : null
        ),
        h(Card, { title: '作品与生成队列', sub: '显示真实生成的文件；收藏、删除和重新生成都会直接作用于文件。' },
          h('div', { style: S.row },
            h('input', { style: Object.assign({}, S.input, { flex: '1 1 auto' }), placeholder: '按描述或模型搜索作品', value: galleryQuery, onChange: function (e) { setGalleryQuery(e.target.value) } }),
            h('button', { type: 'button', style: S.btn, disabled: Boolean(busy), onClick: function () { act({ action: 'mediaGallery', query: galleryQuery, favorite: galleryFav }) } }, '搜索'),
            h('button', { type: 'button', style: galleryFav ? S.btnMain : S.btnGhost, disabled: Boolean(busy), onClick: function () { setGalleryFav(!galleryFav); act({ action: 'mediaGallery', query: galleryQuery, favorite: !galleryFav }) } }, '只看收藏')
          ),
          (queue.paused || queue.interrupted) ? h('div', { style: { padding: '7px 9px', borderRadius: 8, background: '#fff7e6', color: '#8a5a00', fontSize: 12 } },
            (queue.paused ? '队列已暂停：插件重启后不会自动开工。' : '') +
            (queue.interrupted ? ' 上次运行中断：' + (queue.interrupted.prompt || queue.interrupted.id) : ''),
            h('div', { style: S.row },
              h('button', { type: 'button', style: S.btn, disabled: Boolean(busy), onClick: function () { act({ action: 'mediaQueueResume' }) } }, '继续队列'),
              h('button', { type: 'button', style: S.btnGhost, disabled: Boolean(busy), onClick: function () { act({ action: 'mediaQueueClear' }) } }, '清空队列')
            )
          ) : null,
          h('div', { style: S.hint }, (queue.running ? ('正在生成：' + queue.running.prompt) : '空闲') + ' · 等待 ' + (queue.pending || []).length + ' 条' +
            (queue.lastDone ? ' · 上次完成 ' + (queue.lastDone.name || queue.lastDone.id) : '')),
          queue.running ? h('button', { type: 'button', style: S.btnGhost, disabled: Boolean(busy), onClick: function () { act({ action: 'mediaQueueCancel', id: queue.running.id }) } }, '取消正在生成') : null,
          (queue.pending || []).length ? h('div', null, queue.pending.map(function (p) {
            return h('div', { key: p.id, style: S.row }, h('span', { style: S.hint }, (p.status && p.status !== 'pending' ? '[' + (p.status === 'running' ? '生成中' : p.status === 'error' ? '失败' : p.status) + '] ' : '') + (p.prompt || p.id) + (p.error ? ' · ' + p.error : '')), h('button', { type: 'button', style: S.btnGhost, disabled: Boolean(busy), onClick: function () { act({ action: 'mediaQueueCancel', id: p.id }) } }, '取消'))
          })) : null,
          h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill,minmax(140px,1fr))', gap: 8 } }, ((out && out.gallery) || gallery).slice(0, 12).map(function (g) {
            return h('div', { key: g.name, style: { border: '1px solid #d8e8f5', borderRadius: 10, overflow: 'hidden', background: '#fff' } },
              g.kind === 'video' ? h('video', { src: g.url, style: { width: '100%', height: 96, objectFit: 'cover' }, controls: false, muted: true }) : h('img', { src: g.url, style: { width: '100%', height: 96, objectFit: 'cover' } }),
              h('div', { style: { padding: 6, fontSize: 11 } }, (g.prompt || g.name).slice(0, 42), h('div', { style: S.hint }, (g.modelName || '') + ' · ' + (g.favorite ? '★' : '') + ' · ' + Math.round((g.bytes || 0) / 1024) + 'KB' + (g.seed != null ? (' · seed ' + g.seed) : ''))),
              h('div', { style: S.row },
                h('button', { type: 'button', style: S.btnGhost, disabled: Boolean(busy), onClick: function () { act({ action: 'mediaGenerate', mode: g.kind, prompt: g.prompt, negative: g.negative, seed: g.seed, steps: g.steps, width: g.width, height: g.height, familyId: g.familyId }) } }, '复现'),
                h('button', { type: 'button', style: S.btnGhost, disabled: Boolean(busy), onClick: function () { act({ action: 'mediaFavorite', name: g.name, favorite: !g.favorite }) } }, g.favorite ? '取消收藏' : '收藏'),
                h('button', { type: 'button', style: S.btnGhost, disabled: Boolean(busy), onClick: function () { act({ action: 'mediaDelete', name: g.name }) } }, '删除')
              )
            )
          })),
          out && out.queue ? h('div', { style: S.hint }, '队列：运行 ' + (out.queue.running ? 1 : 0) + ' / 等待 ' + (out.queue.pending || []).length) : null
        ),
        h(Card, { title: '音频：转文字 / 朗读 / 字幕', sub: '需要电脑上已有 whisper.cpp 或 piper 及对应模型；没有时会明确提示。' },
          h('div', { style: S.hint }, '语音转文字：' + (audio.whisper && audio.whisper.available ? '可用' : '未找到') + ' · 朗读引擎：' + (audio.piper && audio.piper.available ? '可用' : '未找到') + ' · 内置朗读：' + (audio.builtinTts && audio.builtinTts.available ? '可用' : ((audio.builtinTts && audio.builtinTts.reason) || '未找到')) + ' · 视频合成：' + (audio.ffmpeg && audio.ffmpeg.available ? '可用' : '未找到')),
          h('div', { style: S.row },
            h('input', { style: Object.assign({}, S.input, { flex: '1 1 auto' }), placeholder: '音频文件完整路径', value: audioFile, onChange: function (e) { setAudioFile(e.target.value) } }),
            h('button', { type: 'button', style: S.btn, disabled: Boolean(busy) || !audioFile.trim(), onClick: function () { act({ action: 'audioTranscribe', file: audioFile }) } }, '转成文字')
          ),
          h('textarea', { style: Object.assign({}, S.input, { minHeight: 54, width: '100%' }), value: ttsText, onChange: function (e) { setTtsText(e.target.value) } }),
          h('div', { style: S.row },
            h('button', { type: 'button', style: S.btn, disabled: Boolean(busy) || !ttsText.trim(), onClick: function () { act({ action: 'audioTts', text: ttsText }) } }, '朗读这段文字'),
            h('span', { style: S.hint }, '字幕时间只做整体平移，不会猜测语音边界。')
          ),
          out && out.transcript ? h('div', { style: S.hint }, '转写结果：' + (out.transcript.text || '').slice(0, 400)) : null,
          out && out.tts ? h('div', null, h('div', { style: S.hint }, '朗读文件：' + out.tts.file), h('audio', { controls: true, src: '/api/local-llm/audio-file?name=' + encodeURIComponent(out.tts.name || '') , style: { width: '100%', marginTop: 6 } })) : null,
          h('div', { style: S.row },
            h('input', { style: Object.assign({}, S.input, { flex: '1 1 auto' }), placeholder: 'SRT 字幕文件路径', value: srtFile, onChange: function (e) { setSrtFile(e.target.value) } }),
            h('input', { style: Object.assign({}, S.input, { width: 74 }), placeholder: '偏移毫秒', value: srtOffset, onChange: function (e) { setSrtOffset(e.target.value) } }),
            h('button', { type: 'button', style: S.btn, disabled: Boolean(busy) || !srtFile.trim(), onClick: function () { act({ action: 'audioShift', file: srtFile, offsetMs: Number(srtOffset) || 0 }) } }, '整体平移字幕')
          ),
          out && out.srt ? h('div', { style: S.hint }, '字幕输出：' + out.srt.file) : null
        ),
        h(Card, { title: '工具调用演练（只读）', sub: '看看模型会不会按格式调用工具；只检查格式，不会真的执行任何操作。' },
          h('textarea', { style: Object.assign({}, S.input, { minHeight: 90, width: '100%', fontFamily: 'ui-monospace,monospace', fontSize: 11 }), placeholder: '粘贴工具说明 JSON，例如 [{"type":"function","function":{"name":"read_file","parameters":{...}}}]', value: drillTools, onChange: function (e) { setDrillTools(e.target.value) } }),
          h('input', { style: Object.assign({}, S.input, { width: '100%' }), value: drillPrompt, onChange: function (e) { setDrillPrompt(e.target.value) } }),
          h('button', { type: 'button', style: S.btnMain, disabled: Boolean(busy), onClick: function () {
            var tools = []
            try { tools = JSON.parse(drillTools || '[]') } catch (e) { setErr('工具 JSON 格式不对：' + e.message); return }
            act({ action: 'drillRun', tools: tools, prompt: drillPrompt })
          } }, '开始演练'),
          out && out.drill ? h('div', { style: S.hint }, '解析出 ' + out.drill.parsedCalls.length + ' 次调用 · 通过 ' + out.drill.passed + ' / 失败 ' + out.drill.failed + '\n' + (out.drill.raw || '').slice(0, 300)) : null
        ),
        h(Card, { title: '实验功能开关', sub: '默认是稳妥配置；改动会在下一次启动或请求时生效。' },
          [
            ['按顺序处理请求，避免一起抢模型', 'fairness', settings.fairness !== false],
            ['把对话记忆保存到硬盘', 'kvDisk', settings.kvDisk !== false],
            ['保留请求记录，方便重放', 'replay', settings.replay !== false],
            ['自动配对小模型加速', 'specAutoPair', settings.specAutoPair !== false],
            ['只读工具模式（更安全）', 'readOnly', Boolean(settings.readOnly)],
            ['只用本机（不检查模型更新）', 'offline', settings.degradation === 'offline'],
          ].map(function (x) {
            return h('label', { key: x[1], style: Object.assign({}, S.hint, { display: 'block', padding: '3px 0' }) },
              h('input', { type: 'checkbox', checked: x[2], onChange: function (e) {
                var patch = {}; patch[x[1]] = e.target.checked
                if (x[1] === 'offline') patch.degradation = e.target.checked ? 'offline' : 'auto'
                patchLab(patch)
              } }), ' ' + x[0]
            )
          })
        ),
        h(Card, { title: '从其他软件导入已有模型', sub: '扫描 Ollama / LM Studio 里已经下好的模型；同一个硬盘时用硬链接，不复制大文件。' },
          h('button', { type: 'button', style: S.btn, disabled: Boolean(busy), onClick: function () { act({ action: 'externalScan' }) } }, '扫描'),
          out && out.external ? h('div', { style: S.hint }, 'Ollama ' + (out.external.ollama || []).length + ' 个 · LM Studio ' + (out.external.lmstudio || []).length + ' 个\n' + (out.external.ollama || []).concat(out.external.lmstudio || []).slice(0, 8).map(function (x) { return x.name; }).join('；')) : null,
          out && out.external && (out.external.ollama || []).length ? h('button', { type: 'button', style: S.btnMain, disabled: Boolean(busy), onClick: function () {
            act({ action: 'externalImport', entries: out.external.ollama.concat(out.external.lmstudio || []) }, '已导入')
          } }, '全部导入') : null
        ),
        h(Card, { title: '诊断包', sub: '把运行状态、脱敏后的配置和日志末尾打成一个压缩包，方便反馈问题。' },
          h('button', { type: 'button', style: S.btn, disabled: Boolean(busy), onClick: function () { act({ action: 'diagnostics' }) } }, '生成诊断包'),
          out && out.ok && out.zip ? h('div', null,
            h('div', { style: S.hint }, '已生成：' + out.zip),
            h('div', { style: S.row },
              h('button', { type: 'button', style: S.btnGhost, onClick: function () { act({ action: 'openFolder', path: out.zip.replace(/[\\/][^\\/]+$/, '') }) } }, '打开文件夹'),
              h('button', { type: 'button', style: S.btnGhost, onClick: function () { try { navigator.clipboard.writeText(out.zip) } catch (e) {} } }, '复制路径')
            )
          ) : null
        ),
        h('div', { style: S.hint }, '这些工具不会影响日常使用；如果结果异常，可以在「关于」页生成诊断包反馈。')
      )
    }

    // ---------- 设置侧栏图标（官方 settings.section 没有 icon 字段，认领 nav 行） ----------
    var NAV_ROW_SELECTOR = '[role="dialog"] nav button'
    var NAV_ICON_ATTR = 'data-dsh-local-llm-nav-icon'
    function navMaskUrl() {
      var svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect x="3" y="3" width="18" height="18" rx="5" fill="none" stroke="#000" stroke-width="1.6"/><rect x="8" y="8" width="8" height="8" rx="2" fill="#000" opacity=".35"/><path d="M8 8H4M8 12H4M8 16H4M16 8h4M16 12h4M16 16h4M8 8V4M12 8V4M16 8V4M8 16v4M12 16v4M16 16v4" stroke="#000" stroke-width="1.2" opacity=".7"/><path d="M11 11.2h3.2M11 14h2.2" stroke="#000" stroke-width="1.7" stroke-linecap="round"/></svg>'
      return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)
    }
    function claimNavIcon(readLabel) {
      var style = document.createElement('style')
      style.textContent = '[' + NAV_ICON_ATTR + '] svg{display:none}[' + NAV_ICON_ATTR + ']::before{content:"";flex:none;width:16px;height:16px;background-color:currentColor;-webkit-mask-image:url("' + navMaskUrl() + '");mask-image:url("' + navMaskUrl() + '");-webkit-mask-repeat:no-repeat;mask-repeat:no-repeat;-webkit-mask-position:center;mask-position:center;-webkit-mask-size:contain;mask-size:contain}'
      document.head.appendChild(style)
      function sync() {
        var want = String(readLabel() || '').trim()
        if (!want) return
        var rows = document.querySelectorAll(NAV_ROW_SELECTOR)
        for (var i = 0; i < rows.length; i++) {
          var row = rows[i]
          if (String(row.textContent || '').trim() === want) row.setAttribute(NAV_ICON_ATTR, '')
          else row.removeAttribute(NAV_ICON_ATTR)
        }
      }
      sync()
      try {
        var ob = new MutationObserver(sync)
        ob.observe(document.body, { childList: true, subtree: true, characterData: true })
        return function () { try { ob.disconnect() } catch (e) {}; style.remove() }
      } catch (e) { return function () { style.remove() } }
    }

    function apply(ctx) {
      var t = function (k) { return (DICT.zh && DICT.zh[k]) || k }
      try {
        if (ctx.locale) {
          ctx.effect(function () { return ctx.locale.register(NS, DICT) }, 'local-llm: locale')
          t = ctx.locale.bind(NS)
        }
      } catch (e) {}
      var labelOf = function () {
        try {
          return ctx.locale && ctx.locale.getSnapshot && ctx.locale.getSnapshot().active === 'en' ? DICT.en.nav : DICT.zh.nav
        } catch (e) { return DICT.zh.nav }
      }
      try {
        ctx.effect(function () {
          return ctx.slots.inject('settings.section', function () {
            return ctx.slots.register({
              name: 'settings.section',
              id: 'local-llm',
              order: 88,
              label: labelOf,
              locale: NS,
            }, LocalLlmSection)
          })
        }, 'local-llm: settings section')
      } catch (e) {}
      try {
        ctx.effect(function () {
          return ctx.slots.inject('conversation.input.model.options', function () {
            return ctx.slots.register({
              name: 'conversation.input.model.options',
              id: 'local-llm-context',
              order: 12,
              locale: NS,
            }, LocalContextSlider)
          })
        }, 'local-llm: model context slider')
      } catch (e) {}
      try {
        ctx.effect(function () {
          return ctx.slots.inject('conversation.input.overlay', function () {
            return ctx.slots.register({
              name: 'conversation.input.overlay',
              id: 'local-llm-media-card',
              order: 20,
              locale: NS,
            }, LocalMediaOverlay)
          })
        }, 'local-llm: composer media card')
      } catch (e) {}
      try {
        ctx.effect(function () {
          return ctx.slots.inject('conversation.input.overlay', function () {
            return ctx.slots.register({
              name: 'conversation.input.overlay',
              id: 'local-llm-write-info',
              order: 21,
              locale: NS,
            }, WriteInfoOverlay)
          })
        }, 'local-llm: write info card')
      } catch (e) {}
      try { ctx.effect(function () { return claimNavIcon(labelOf) }, 'local-llm: settings nav icon') } catch (e) {}
      try {
        if (typeof document !== 'undefined') {
          var tag = document.createElement('style')
          tag.textContent = '.llm-btn{transition:background .15s ease,border-color .15s ease}.llm-btn:hover:not(:disabled){background:rgba(77,107,254,0.10);border-color:rgba(77,107,254,0.42)}.llm-btn-main:hover:not(:disabled){background:rgba(77,107,254,0.24);transform:translateY(-1px)}.llm-btn:disabled,.llm-btn-main:disabled{cursor:not-allowed;opacity:.55}.llm-card{transition:border-color .18s ease}.llm-card:hover{border-color:rgba(77,107,254,0.26)}.llm-quant-row:hover{background:rgba(128,128,128,0.05)}@keyframes llmspin{to{transform:rotate(360deg)}}.llm-spin{animation:llmspin 1s linear infinite}'
          document.head.appendChild(tag)
        }
      } catch (e) {}
    }

    exports.apply = apply
    exports.inject = ['slots', 'locale']
    exports.__test = { LocalLlmSection, PageBoundary, normalizeSnapshot, Landing, DriverPage, PerformancePage, ServerPage, DownloadPage, LocalContextSlider, ProcessFoldDock, WriteInfoOverlay, MediaPage, MediaModelsPage, MediaModelsPanel, MediaApiCard, MediaTelaCard, MediaRecipesCard, PrivacyPage, DisplayPage, fmtRelativeTime, friendlyError, DICT, NS, CONFIG_URL, WRITE_STATUS_URL, vendorInfo, VENDOR_LOGOS }
    return module.exports
  },
})
