import {optimizeWorkforce} from './workforce-plan.mjs';
self.onmessage=event=>{
 try{const result=optimizeWorkforce(event.data.raw,event.data.options);const {model,...serializable}=result;self.postMessage({result:serializable});}
 catch(error){self.postMessage({error:error.message||'The optimization could not finish.'});}
};
