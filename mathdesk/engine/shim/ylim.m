## ylim ([lo hi]) sets the vertical range; ylim ("auto") resets it.
function ylim (v)
  if (ischar (v)) v = []; endif
  __mdfig__ ("set", "ylim", v(:).');
  __mdfig__ ("emit");
endfunction
