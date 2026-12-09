## Set the zlabel of the plot.
function zlabel (txt)
  if (nargin != 1 || ! ischar (txt))
    print_usage ();
  endif
  __mdfig__ ("set", "zlabel", txt);
  __mdfig__ ("emit");
endfunction
