  color(id) { return this.TC[this.G[id].t]; }
  dotOf(id) { return 'background:' + this.color(id) + (this.G[id].t === '输出' ? ';border-radius:2px' : ''); }
  isCited(id) { return this.CITED.indexOf(id) >= 0; }
  follow() { return this.state.follow; }
  cursorCites() { return this.follow() ? (this.PARA[this.state.cursor] || []) : []; }
  onCursor(id) { return this.cursorCites().indexOf(id) >= 0; }
  clip(name, max) { return name.length > max ? name.slice(0, max - 1) + '…' : name; }
  stop(e) { if (e && e.stopPropagation) e.stopPropagation(); }
  relsOf(id) {
    var self = this;
    return (this.G[id].nb || []).map(function (p) {
      return { name: self.G[p[0]].n, rel: p[1], cls: p[1] === '冲突' ? 'rel cf' : 'rel' };
    });
  }
  insert(id) {
    var k = this.state.cursor, ins = Object.assign({}, this.state.ins), cur = ins[k] || [];
    if (cur.some(function (x) { return x.id === id; })) {
      this.setState({ toast: '这一段已经引用过「' + this.G[id].n + '」', opened: null });
      return;
    }
    ins[k] = cur.concat([{ id: id }]);
    this.setState({ ins: ins, toast: '已插入正文：[[' + this.G[id].n + ']]', opened: null });
  }
  openPage(id) { this.setState({ opened: this.G[id].n, toast: null }); }
  insertedFor(k) {
    var self = this;
    return (this.state.ins[k] || []).map(function (x) {
      return { name: self.G[x.id].n, dot: self.dotOf(x.id) };
    });
  }
  paraStyle(k) { return this.state.cursor === k ? 'background:rgba(52,87,213,.045)' : 'background:transparent'; }
  railStyle(k) { return this.state.cursor === k ? 'background:#3457D5' : 'background:transparent'; }
  noteText() {
    if (this.state.toast) return this.state.toast;
    if (this.state.opened) return '已在右侧新开一栏：' + this.state.opened;
    return '';
  }
  toggleFollow() { this.setState({ follow: !this.state.follow }); }
  recall(id) {
    var g = this.G[id], self = this;
    return {
      id: id, name: g.n, type: g.t, dotStyle: this.dotOf(id), sum: g.s,
      quote: g.q || '', hasQuote: !!g.q, noQuote: !g.q,
      rels: this.relsOf(id), nbCount: (g.nb || []).length,
      stateText: this.isCited(id) ? '已引用' : '未引用 · 一跳外',
      cite: function (e) { self.stop(e); self.insert(id); },
      open: function (e) { self.stop(e); self.openPage(id); }
    };
  }
