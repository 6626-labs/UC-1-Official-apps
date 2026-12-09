## xlim ([lo hi]) sets the horizontal range; xlim ("auto") resets it.
function xlim (v)
  if (ischar (v)) v = []; endif
  __mdfig__ ("set", "xlim", v(:).');
  __mdfig__ ("emit");
endfunction
