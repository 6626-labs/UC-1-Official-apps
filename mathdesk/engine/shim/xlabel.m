## Set the xlabel of the plot.
function xlabel (txt)
  if (nargin != 1 || ! ischar (txt))
    print_usage ();
  endif
  __mdfig__ ("set", "xlabel", txt);
  __mdfig__ ("emit");
endfunction
