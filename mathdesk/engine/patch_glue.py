#!/usr/bin/env python3
"""Remove dynamic code evaluation from the Emscripten glue (octave.js).

The page's security policy allows WebAssembly but not JavaScript eval. The
glue (embind) builds three kinds of function with `new Function`. This
rewrites each as an ordinary closure that does the same, so no eval is
needed. Run once on the original octave.js:

  patch_glue.py <octave.js from octave-wasm 0.0.1> <patched octave.js>
"""
import re, sys

src = open(sys.argv[1], encoding="utf-8").read()

def swap(text, start, end, new, keep_end=False):
    i = text.index(start)
    j = text.index(end, i) + (0 if keep_end else len(end))
    return text[:i] + new + text[j:]

# 1. Named functions (for error classes and constructors).
src = swap(src, "function createNamedFunction(name,body){", ")(body)}",
  'function createNamedFunction(name,body){name=makeLegalFunctionName(name);var f=function(){return body.apply(this,arguments)};try{Object.defineProperty(f,"name",{value:name})}catch(e){}return f}')

# 2. Bound C++ functions and methods.
src = swap(src, "function craftInvokerFunction(", "return invokerFunction}function ensureOverloadTable",
  '''function craftInvokerFunction(humanName,argTypes,classType,cppInvokerFunc,cppTargetFunc){var argCount=argTypes.length;if(argCount<2){throwBindingError("argTypes array size mismatch! Must at least get return value and 'this' types!")}var isClassMethodFunc=argTypes[1]!==null&&classType!==null;var needsDestructorStack=false;for(var i=1;i<argTypes.length;++i){if(argTypes[i]!==null&&argTypes[i].destructorFunction===undefined){needsDestructorStack=true;break}}var returns=argTypes[0].name!=="void";return function(){if(arguments.length!==argCount-2){throwBindingError("function "+humanName+" called with "+arguments.length+" arguments, expected "+(argCount-2)+" args!")}var destructors=needsDestructorStack?[]:null;var wired=[];if(isClassMethodFunc){wired.push(argTypes[1].toWireType(destructors,this))}for(var i=0;i<argCount-2;++i){wired.push(argTypes[i+2].toWireType(destructors,arguments[i]))}var rv=cppInvokerFunc.apply(null,[cppTargetFunc].concat(wired));if(needsDestructorStack){runDestructors(destructors)}else{for(var i=isClassMethodFunc?1:2;i<argTypes.length;++i){var w=i===1?0:(isClassMethodFunc?i-1:i-2);if(argTypes[i].destructorFunction!==null){argTypes[i].destructorFunction(wired[w])}}}if(returns){return argTypes[0].fromWireType(rv)}}}function ensureOverloadTable''', keep_end=False)
src = src.replace("function ensureOverloadTableensureOverloadTable", "function ensureOverloadTable")

# 3. Method callers for val.
src = swap(src, 'var functionName=makeLegalFunctionName("methodCaller_"+signatureName);', "var invokerFunction=new_(Function,params).apply(null,args);",
  'var invokerFunction=function(handle,name,destructors,args){var offset=0;var vals=[];for(var i=0;i<argCount-1;++i){vals.push(types[1+i].readValueFromPointer(args+offset));offset+=types[i+1]["argPackAdvance"]}var rv=handle[name].apply(handle,vals);for(var i=0;i<argCount-1;++i){if(types[i+1]["deleteObject"]){types[i+1].deleteObject(vals[i])}}if(!retType.isVoid){return retType.toWireType(destructors,rv)}};')

assert "new Function" not in src and "new_(Function" not in src
open(sys.argv[2], "w", encoding="utf-8").write(src)
print("patched", sys.argv[2])
