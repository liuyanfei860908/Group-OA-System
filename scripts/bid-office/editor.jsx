import React from 'react';
import {createRoot} from 'react-dom/client';
import {DocxEditor} from '@docx-editor.dev/react';
import zh from '@docx-editor.dev/i18n/zh-CN';
import '@docx-editor.dev/react/styles.css';
import './page.css';
import {ColumnPreview} from './chart.jsx';
import {bodyPacket} from './body-packet.mjs';

const root=createRoot(document.querySelector('main'));
window.openBidEditor=(bytes,host)=>{
  let ready=false;
  window.addEventListener('keydown',event=>{
    if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='s'&&!event.altKey){
      event.preventDefault();
      event.stopImmediatePropagation();
      if(ready&&!event.repeat)host.save();
    }
  },true);
  window.addEventListener('beforeunload',event=>{
    if(host.hasChanges()){
      event.preventDefault();
      event.returnValue=true;
    }
  });
  root.render(<DocxEditor title={host.title} document={new Uint8Array(bytes)} locale="zh-CN" i18n={zh}
    menu={false} navigation={false} rulers={true} fonts={[]} fontNotice={false}
    zoomMode={{type:'fit',fit:'pageWidth',maxZoom:1.15}}
    onReady={editor=>{
      if(editor.snapshot().openFailure)return host.failed();
      ready=true;
      host.ready({
        jump(index){
          if(!editor.exec({type:'goToBookmark',name:'bid'+index}).ok)return false;
          const range=editor.getSelectionRange(),paragraphs=editor.getParagraphs();
          const i=paragraphs.findIndex(p=>p.blockId===range?.head.blockId);
          if(i>=0&&paragraphs[i+1]){
            const caret={blockId:paragraphs[i+1].blockId,offset:0};
            editor.exec({type:'setSelection',range:{...range,anchor:caret,head:caret}});
          }
          editor.focus();
          if(i>=0)editor.scrollToBlock(paragraphs[i].blockId,{block:'start',offsetPx:42});
          return true;
        },
        insert:text=>editor.exec({type:'replaceText',text}).ok,
        save:async()=>bodyPacket(await editor.save())
      });
    }}
    onSave={host.save}
    onChange={change=>{if(ready&&!change.source)host.changed()}}>
    <DocxEditor.UnsupportedElement match={item=>item.graphicKind==='chart'}>
      {({element})=><ColumnPreview element={element}/>}
    </DocxEditor.UnsupportedElement>
  </DocxEditor>);
};