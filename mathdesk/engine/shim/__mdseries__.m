## Cuts a long series to at most 20000 points so the page stays quick.
function v = __mdseries__ (v)
  v = v(:).';
  if (numel (v) > 20000)
    v = v(round (linspace (1, numel (v), 20000)));
  endif
endfunction
