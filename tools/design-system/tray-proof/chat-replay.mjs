// Local HA WebSocket fixture. Only an explicitly scripted text question may
// reach the native intent-stage mock; nothing connects to an upstream socket.
export function createChatReplay() {
  const scripts=new Map(),runs=[];
  return {runs,
    respond(question,reply,{hold=false,error}={}){scripts.set(question,{reply,hold,error});},
    accept(msg,socket) {
      if(msg.start_stage!=='intent' || msg.end_stage!=='intent' || typeof msg.input?.text!=='string')return false;
      const script=scripts.get(msg.input.text);if(!script)return false;
      const id=msg.id,conversation='authored-chat-'+(runs.length+1);
      const send=(type,data={})=>socket.send(JSON.stringify({id,type:'event',event:{type,data}}));
      let text='',finished=false;
      const run={question:msg.input.text,id,conversation,requestConversation:msg.conversation_id ?? null,
        chunk(words){if(finished)return;text+=words;send('intent-progress',{chat_log_delta:{content:words}});},
        finish(words=script.reply){if(finished)return;finished=true;
          send('intent-end',{intent_output:{conversation_id:conversation,response:{speech:{plain:{speech:words??text}}}}});
          send('run-end');},
        fail(message='Authored reply unavailable'){if(!finished){finished=true;send('error',{code:'intent-failed',message});}}
      };
      runs.push(run);
      socket.send(JSON.stringify({type:'result',id,success:true,result:null}));
      send('run-start',{pipeline:'authored-text',runner_data:{}});
      send('intent-start',{engine:'conversation.authored',intent_input:msg.input.text});
      if(!script.hold){if(script.error)run.fail(script.error);else{run.chunk(script.reply);run.finish();}}
      return true;
    }};
}
