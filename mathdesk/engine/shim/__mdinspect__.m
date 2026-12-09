## Prints the value of one variable for the inspector, cut to a readable size.
function __mdinspect__ (name)
  v = evalin ("base", name);
  if ((isnumeric (v) || islogical (v) || ischar (v)) && ndims (v) == 2 && (rows (v) > 60 || columns (v) > 12))
    printf ("%s is %dx%d %s. First %d rows and %d columns:\n\n", name, rows (v), columns (v), class (v), min (rows (v), 60), min (columns (v), 12));
    v = v(1:min (rows (v), 60), 1:min (columns (v), 12));
  endif
  disp (v);
endfunction
